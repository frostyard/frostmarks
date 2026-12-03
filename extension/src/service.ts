import { hostPattern, lodgeOrigin, sameHost } from "./address";
import type { BrowserApi } from "./browser";
import { randomToken, s256 } from "./crypto";
import { ServiceError } from "./errors";
import {
  type AccessRequest,
  type Client,
  type ExtensionState,
  emptyState,
  isRecord,
  STORAGE_KEY,
  setupStep,
  stateFromStorage,
  type Tokens,
} from "./state";

export const CLIENT_REPLACED_MESSAGE = "lodge no longer knew this browser. Connect to sign in again.";

interface ConnectBudget {
  checked: boolean;
  replaced: boolean;
}

export interface HttpResponse {
  status: number;
  headers: { get(name: string): string | null };
  text(): Promise<string>;
}

export type FetchLike = (url: string, init?: RequestInit) => Promise<HttpResponse>;

export interface ServiceOptions {
  api: BrowserApi;
  fetch?: FetchLike;
  now?: () => number;
  clientName?: string;
  storageKey?: string;
  // The E2E build (never released) sees each access token as ending 60
  // seconds after it was issued, with a 10-second refresh threshold.
  e2e?: boolean;
}

interface OauthTokensReply {
  access_token?: unknown;
  refresh_token?: unknown;
  expires_in?: unknown;
  [key: string]: unknown;
}

function accessTokenLifetimeMs(e2e: boolean, expiresIn: unknown): number {
  if (e2e) return 60_000;
  return typeof expiresIn === "number" && Number.isFinite(expiresIn) && expiresIn > 0 ? expiresIn * 1000 : 3_600_000;
}

function errorCode(body: string): string | undefined {
  try {
    const parsed: unknown = JSON.parse(body);
    if (isRecord(parsed) && typeof parsed.error === "string") return parsed.error;
  } catch {
    // A non-JSON refusal has no code.
  }
  return undefined;
}

function mcpError(body: unknown): boolean {
  return isRecord(body) && isRecord(body.error);
}

function mcpMessage(body: unknown): string | undefined {
  if (!isRecord(body)) return undefined;
  const error = body.error;
  if (isRecord(error) && typeof error.message === "string") return error.message;
  return undefined;
}

function mcpResult(body: unknown): unknown {
  if (!isRecord(body)) return undefined;
  return body.result;
}

// toolRefusal reads an MCP tool result that ran and failed: the app's text,
// such as already_exists or insufficient_scope, is what the popup shows.
function toolRefusal(result: unknown): string | undefined {
  if (!isRecord(result) || result.isError !== true) return undefined;
  const content = Array.isArray(result.content) ? result.content : [];
  const texts = content
    .map((part) => (isRecord(part) && typeof part.text === "string" ? part.text : undefined))
    .filter((text): text is string => text !== undefined);
  return texts.join("\n").trim() || "the tool refused the call";
}

function folderPaths(result: unknown): string[] {
  const structured = structuredContent(result);
  const folders = Array.isArray(structured?.folders) ? structured.folders : [];
  return folders
    .map((folder) => (isRecord(folder) && typeof folder.path === "string" ? folder.path : undefined))
    .filter((path): path is string => path !== undefined);
}

function structuredContent(result: unknown): Record<string, unknown> | undefined {
  if (!isRecord(result)) return undefined;
  const structured = result.structuredContent;
  return isRecord(structured) ? structured : undefined;
}

function toolNames(result: unknown): string[] {
  if (!isRecord(result) || !Array.isArray(result.tools)) return [];
  return result.tools
    .map((tool) => (isRecord(tool) && typeof tool.name === "string" ? tool.name : undefined))
    .filter((name): name is string => name !== undefined)
    .sort();
}

// ExtensionService owns the persisted setup state and is the only part that
// talks to lodge. One instance runs in the background; a refresh is
// serialized on it, and the MCP session is kept in memory.
export class ExtensionService {
  private readonly api: BrowserApi;
  private readonly fetch: FetchLike;
  private readonly now: () => number;
  private readonly clientName: string;
  private readonly storageKey: string;
  private readonly e2e: boolean;
  private state: ExtensionState = emptyState();
  private refreshInFlight: Promise<Tokens> | null = null;
  // epoch changes when the address or the sign-in changes. An operation that
  // finishes later must not write a client or tokens into the new connection.
  private epoch = 0;
  // Address changes run one at a time: an overlapping change waits for the
  // previous sign-out, so no credential is paired with another origin.
  private addressChain: Promise<void> = Promise.resolve();
  // The MCP session id is kept in memory only (design/browser-extension.md).
  private sessionId: string | undefined;
  private initializing: Promise<void> | null = null;
  // Every transmitted JSON-RPC request gets its own id, retries included.
  private requestSeq = 0;

  constructor(options: ServiceOptions) {
    this.api = options.api;
    this.fetch = options.fetch ?? ((url, init) => fetch(url, init));
    this.now = options.now ?? (() => Date.now());
    const gecko = /Firefox\//.test(globalThis.navigator?.userAgent ?? "");
    this.clientName = options.clientName ?? `frostmarks extension (${gecko ? "Firefox" : "Chromium"})`;
    this.storageKey = options.storageKey ?? STORAGE_KEY;
    this.e2e = options.e2e ?? false;
  }

  get current(): ExtensionState {
    return this.state;
  }

  get step() {
    return setupStep(this.state);
  }

  async load(): Promise<ExtensionState> {
    const stored = await this.api.storage["local"].get(this.storageKey);
    this.state = stateFromStorage(stored[this.storageKey]);
    return this.state;
  }

  private async persist(): Promise<void> {
    await this.api.storage["local"].set({ [this.storageKey]: this.state });
  }

  hasPermission(): Promise<boolean> {
    if (!this.state.origin) return Promise.resolve(false);
    return this.api.permissions.contains({ origins: [hostPattern(this.state.origin)] });
  }

  requestPermission(): Promise<boolean> {
    if (!this.state.origin) return Promise.resolve(false);
    return this.api.permissions.request({ origins: [hostPattern(this.state.origin)] });
  }

  // setAddress keeps the stored origin with its port, while the permission is
  // the scheme and host without it. A new address signs out of the old one,
  // as Sign out does, and removes the old host's permission unless the new
  // address is the same scheme and host (a new port keeps it).
  setAddress(raw: string): Promise<{ origin: string; pattern: string; permissionRemoved: boolean }> {
    const origin = lodgeOrigin(raw);
    const run = this.addressChain.then(() => this.doSetAddress(origin));
    this.addressChain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async doSetAddress(origin: string): Promise<{ origin: string; pattern: string; permissionRemoved: boolean }> {
    const previous = this.state.origin;
    let permissionRemoved = false;
    if (previous && previous !== origin) {
      await this.doSignOut();
      this.state.client = undefined;
      this.state.redirectUri = undefined;
      if (!sameHost(previous, origin)) {
        await this.api.permissions.remove({ origins: [hostPattern(previous)] });
        permissionRemoved = true;
      }
    }
    if (previous !== origin) this.epoch += 1;
    this.state.origin = origin;
    await this.persist();
    return { origin, pattern: hostPattern(origin), permissionRemoved };
  }

  private isCurrent(origin: string, epoch: number, refresh?: string): boolean {
    if (this.epoch !== epoch || this.state.origin !== origin) return false;
    if (refresh !== undefined && this.state.tokens?.refresh !== refresh) return false;
    return true;
  }

  private assertCurrent(origin: string, epoch: number, refresh?: string): void {
    if (!this.isCurrent(origin, epoch, refresh)) {
      throw new ServiceError("stale", "The address or the sign-in changed; the result is discarded");
    }
  }

  // Every outbound OAuth request checks the exact destination's host
  // permission first, and a lost permission keeps the stored credentials.
  private async assertOriginPermission(origin: string): Promise<void> {
    const granted = await this.api.permissions.contains({ origins: [hostPattern(origin)] });
    if (!granted) throw new ServiceError("needs-permission", "Needs permission for lodge");
  }

  // isUnboundExpired retires only a client this extension registered more than
  // lodge's 24-hour window ago that no sign-in ever bound. A client with tokens
  // or with any sign-in history is kept.
  private isUnboundExpired(client: Client): boolean {
    if (client.everBound || client.registeredAt === undefined) return false;
    return this.now() - client.registeredAt >= 24 * 60 * 60 * 1000;
  }

  // ensureClient reuses the client only while the origin and the browser's
  // redirect URI are both the same; otherwise it registers again. It is bound
  // to the origin and epoch of the operation that asked.
  async ensureClient(origin = this.state.origin, epoch = this.epoch): Promise<Client> {
    if (!origin) throw new ServiceError("address", "Set lodge's address first");
    const redirectUri = this.api.identity.getRedirectURL();
    const existing = this.state.client;
    if (existing && existing.origin === origin && existing.redirectUri === redirectUri) {
      if (!this.isUnboundExpired(existing)) return existing;
      this.assertCurrent(origin, epoch);
      this.state.client = undefined;
      this.state.redirectUri = undefined;
      await this.persist();
    }
    await this.assertOriginPermission(origin);
    const response = await this.fetch(`${origin}/oauth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        client_name: this.clientName,
        redirect_uris: [redirectUri],
        token_endpoint_auth_method: "none",
      }),
    });
    const text = await response.text();
    this.assertCurrent(origin, epoch);
    if (response.status !== 201) {
      throw new ServiceError("register-failed", text.trim() || `register answered ${response.status}`, response.status);
    }
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      throw new ServiceError("register-failed", "register did not answer JSON", response.status);
    }
    if (!isRecord(body) || typeof body.client_id !== "string" || body.client_id === "") {
      throw new ServiceError("register-failed", "register answered no client_id", response.status);
    }
    this.assertCurrent(origin, epoch);
    const client: Client = { id: body.client_id, redirectUri, origin, registeredAt: this.now(), everBound: false };
    this.state.client = client;
    this.state.redirectUri = redirectUri;
    await this.persist();
    return client;
  }

  // connect runs the setup steps up to sign-in. An invalid_client at the
  // token step clears the client, and setup registers once more.
  async connect(): Promise<{ step: string; message?: string }> {
    const origin = this.state.origin;
    if (!origin) throw new ServiceError("address", "Set lodge's address first");
    const epoch = this.epoch;
    if (!(await this.hasPermission())) {
      throw new ServiceError("needs-permission", "Needs permission for lodge");
    }
    this.assertCurrent(origin, epoch);
    if (this.state.tokens) return { step: setupStep(this.state) };
    const budget: ConnectBudget = { checked: false, replaced: false };
    for (;;) {
      const client = await this.ensureClient(origin, epoch);
      try {
        await this.signIn(client, origin, epoch, budget);
        this.assertCurrent(origin, epoch);
        return { step: setupStep(this.state) };
      } catch (error) {
        if (error instanceof ServiceError && error.code === "client-replaced") {
          this.assertCurrent(origin, epoch);
          return { step: setupStep(this.state), message: CLIENT_REPLACED_MESSAGE };
        }
        if (error instanceof ServiceError && error.code === "invalid-client" && !budget.replaced) {
          budget.replaced = true;
          this.assertCurrent(origin, epoch);
          this.state.client = undefined;
          this.state.redirectUri = undefined;
          await this.persist();
          continue;
        }
        throw error;
      }
    }
  }

  // signIn runs the web-auth flow with a fresh state and PKCE verifier, and
  // checks `state` before it swaps the code. A mismatch sends no token request.
  async signIn(
    client: Client,
    origin = this.state.origin,
    epoch = this.epoch,
    budget: ConnectBudget = { checked: false, replaced: false },
  ): Promise<void> {
    if (!origin) throw new ServiceError("address", "Set lodge's address first");
    const verifier = randomToken(32);
    const challenge = await s256(verifier);
    const stateParam = randomToken(16);
    const authorize = new URL("/oauth/authorize", origin);
    authorize.searchParams.set("response_type", "code");
    authorize.searchParams.set("client_id", client.id);
    authorize.searchParams.set("redirect_uri", client.redirectUri);
    authorize.searchParams.set("scope", "mcp");
    authorize.searchParams.set("state", stateParam);
    authorize.searchParams.set("code_challenge", challenge);
    authorize.searchParams.set("code_challenge_method", "S256");
    await this.assertOriginPermission(origin);

    let redirect: string | undefined;
    let flowError: unknown;
    try {
      redirect = await this.api.identity.launchWebAuthFlow({ url: authorize.href, interactive: true });
    } catch (error) {
      flowError = error;
    }
    if (flowError || !redirect) {
      const failure = new ServiceError(
        "signin-cancelled",
        flowError instanceof Error ? flowError.message : "The sign-in flow closed without an answer",
      );
      if (!budget.checked) {
        budget.checked = true;
        if ((await this.clientCheck(client, origin, epoch, budget)) === "replaced") {
          throw new ServiceError("client-replaced", CLIENT_REPLACED_MESSAGE);
        }
      }
      throw failure;
    }
    const back = new URL(redirect);
    const code = back.searchParams.get("code");
    if (!code) {
      if (!budget.checked) {
        budget.checked = true;
        if ((await this.clientCheck(client, origin, epoch, budget)) === "replaced") {
          throw new ServiceError("client-replaced", CLIENT_REPLACED_MESSAGE);
        }
      }
      throw new ServiceError("signin-cancelled", "The sign-in flow answered no code");
    }
    if (back.searchParams.get("state") !== stateParam) {
      throw new ServiceError("state-mismatch", "state mismatch: the code is refused");
    }
    this.assertCurrent(origin, epoch);

    const response = await this.postForm(origin, "/oauth/token", {
      grant_type: "authorization_code",
      code,
      redirect_uri: client.redirectUri,
      client_id: client.id,
      code_verifier: verifier,
    });
    const text = await response.text();
    if (response.status !== 200) {
      const code = errorCode(text);
      if (code === "invalid_client") {
        throw new ServiceError("invalid-client", "lodge refused the client", response.status);
      }
      throw new ServiceError("token-failed", text.trim() || `token answered ${response.status}`, response.status);
    }
    const body = JSON.parse(text) as OauthTokensReply;
    if (typeof body.access_token !== "string" || typeof body.refresh_token !== "string") {
      throw new ServiceError("token-failed", "the token reply is missing a token", response.status);
    }
    this.assertCurrent(origin, epoch);
    this.state.tokens = {
      access: body.access_token,
      refresh: body.refresh_token,
      expiresAt: this.now() + accessTokenLifetimeMs(this.e2e, body.expires_in),
    };
    if (this.state.client) this.state.client.everBound = true;
    await this.persist();
  }

  // clientCheck asks lodge whether it still knows the failed attempt's client.
  // It sends the fixed synthetic refresh token, never a stored one, and acts
  // only on an exact 401 whose JSON error is invalid_client. Any other answer,
  // failure or stale result keeps the client and the original sign-in failure.
  private async clientCheck(
    client: Client,
    origin: string,
    epoch: number,
    budget: ConnectBudget,
  ): Promise<"kept" | "replaced"> {
    let response: HttpResponse;
    try {
      response = await this.postForm(origin, "/oauth/token", {
        grant_type: "refresh_token",
        client_id: client.id,
        refresh_token: "frostmarks-client-check",
      });
    } catch {
      return "kept";
    }
    let text: string;
    try {
      text = await response.text();
    } catch {
      return "kept";
    }
    if (response.status !== 401) return "kept";
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      return "kept";
    }
    if (!isRecord(body) || body.error !== "invalid_client") return "kept";
    if (!this.isCurrent(origin, epoch) || this.state.client?.id !== client.id) return "kept";
    if (budget.replaced) return "kept";
    budget.replaced = true;
    this.state.client = undefined;
    this.state.redirectUri = undefined;
    await this.persist();
    await this.ensureClient(origin, epoch);
    return "replaced";
  }

  // accessToken refreshes an access token that ends within the threshold.
  async accessToken(): Promise<string> {
    const tokens = this.state.tokens;
    if (!tokens) throw new ServiceError("signin-required", "Sign in again");
    const threshold = this.e2e ? 10_000 : 60_000;
    if (tokens.expiresAt - this.now() > threshold) return tokens.access;
    return (await this.refresh()).access;
  }

  // refresh is serialized: concurrent callers share one refresh, because
  // lodge revokes a token family when a refresh token is used twice.
  refresh(): Promise<Tokens> {
    if (this.refreshInFlight) return this.refreshInFlight;
    const running = this.doRefresh().finally(() => {
      this.refreshInFlight = null;
    });
    this.refreshInFlight = running;
    return running;
  }

  private async doRefresh(): Promise<Tokens> {
    const tokens = this.state.tokens;
    const origin = this.state.origin;
    const epoch = this.epoch;
    if (!tokens?.refresh || !origin) throw new ServiceError("signin-required", "Sign in again");
    const response = await this.postForm(origin, "/oauth/token", {
      grant_type: "refresh_token",
      refresh_token: tokens.refresh,
      client_id: this.state.client?.id ?? "",
    });
    const text = await response.text();
    this.assertCurrent(origin, epoch, tokens.refresh);
    if (response.status !== 200) {
      await this.clearTokens();
      throw new ServiceError("refresh-refused", "lodge refused the refresh", response.status);
    }
    const body = JSON.parse(text) as OauthTokensReply;
    if (typeof body.access_token !== "string") {
      await this.clearTokens();
      throw new ServiceError("refresh-refused", "the refresh reply is missing an access token", response.status);
    }
    this.assertCurrent(origin, epoch, tokens.refresh);
    const next: Tokens = {
      access: body.access_token,
      refresh: typeof body.refresh_token === "string" ? body.refresh_token : tokens.refresh,
      expiresAt: this.now() + accessTokenLifetimeMs(this.e2e, body.expires_in),
    };
    this.state.tokens = next;
    // The rotated pair is written together, in one storage write.
    await this.persist();
    return next;
  }

  // signOut revokes the refresh token, then clears the local state whether or
  // not the call worked. It keeps the address and the client. It shares the
  // address chain, so a direct Sign out cannot advance the epoch while an
  // address change is revoking.
  signOut(): Promise<{ revokeFailed: boolean }> {
    const run = this.addressChain.then(() => this.doSignOut());
    this.addressChain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async doSignOut(): Promise<{ revokeFailed: boolean }> {
    const origin = this.state.origin;
    const tokens = this.state.tokens;
    this.epoch += 1;
    this.sessionId = undefined;
    let revokeFailed = false;
    if (origin && tokens?.refresh) {
      try {
        const response = await this.postForm(origin, "/oauth/revoke", {
          token: tokens.refresh,
          token_type_hint: "refresh_token",
          client_id: this.state.client?.id ?? "",
        });
        await response.text();
        revokeFailed = response.status < 200 || response.status >= 300;
      } catch {
        revokeFailed = true;
      }
    }
    this.state.tokens = undefined;
    this.state.request = undefined;
    this.state.tools = undefined;
    await this.persist();
    return { revokeFailed };
  }

  private nextRequestId(): number {
    this.requestSeq += 1;
    return this.requestSeq;
  }

  // initialize opens a Streamable HTTP MCP session on /gateway/mcp and sends
  // the initialized notification. A new worker starts with no session.
  initialize(): Promise<void> {
    if (this.sessionId) return Promise.resolve();
    if (this.initializing) return this.initializing;
    const running = this.doInitialize().finally(() => {
      this.initializing = null;
    });
    this.initializing = running;
    return running;
  }

  private async doInitialize(): Promise<void> {
    const origin = this.state.origin;
    if (!origin) throw new ServiceError("address", "Set lodge's address first");
    const epoch = this.epoch;
    this.sessionId = undefined;
    let opened = await this.mcpPost({
      jsonrpc: "2.0",
      id: this.nextRequestId(),
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "frostmarks-extension", version: "0.0.0" },
      },
    });
    if (opened.status === 401) {
      // Only the handshake is retried on a refresh; no tool call is replayed.
      await this.refresh();
      opened = await this.mcpPost({
        jsonrpc: "2.0",
        id: this.nextRequestId(),
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "frostmarks-extension", version: "0.0.0" },
        },
      });
      if (opened.status === 401) {
        await this.clearTokens();
        throw new ServiceError("signin-required", "Sign in again", opened.status);
      }
    }
    if (opened.status !== 200 || mcpError(opened.body)) {
      throw new ServiceError(
        "session-failed",
        mcpMessage(opened.body) ?? `initialize answered ${opened.status}`,
        opened.status,
      );
    }
    if (!this.sessionId) throw new ServiceError("session-failed", "initialize answered no Mcp-Session-Id");
    try {
      const notified = await this.mcpPost({ jsonrpc: "2.0", method: "notifications/initialized" });
      this.assertCurrent(origin, epoch);
      if (notified.status >= 400) {
        throw new ServiceError("session-failed", `initialized answered ${notified.status}`, notified.status);
      }
    } catch (error) {
      // A handshake that did not finish leaves no session that a later call
      // could mistake for ready.
      if (this.isCurrent(origin, epoch)) this.sessionId = undefined;
      throw error;
    }
  }

  // listTools reads the tools the principal's grant holds. It runs only when
  // the caller asks; nothing polls.
  async listTools(): Promise<string[]> {
    const result = await this.mcpRpc("tools/list", {});
    const tools = toolNames(result);
    this.state.tools = tools;
    await this.persist();
    return tools;
  }

  checkTools(): Promise<string[]> {
    return this.listTools();
  }

  // refreshOnOpen is the options page's fresh read on a user's open. Internal
  // re-renders load the cached state instead, and a new access request never
  // lists the tools.
  async refreshOnOpen(): Promise<string[] | undefined> {
    if (!this.state.origin || !this.state.tokens) return undefined;
    if (!(await this.hasPermission())) return undefined;
    return this.listTools();
  }

  // requestAccess asks for marks:read and marks:write on /, keeps the consent
  // link and its expiry, and opens the link in a tab. It never fetches the
  // consent page, and it does not list the tools.
  async requestAccess(): Promise<AccessRequest> {
    const result = await this.mcpRpc("tools/call", {
      name: "request_access",
      arguments: {
        app: "marks",
        items: [
          { cap: "marks:read", sel: { folder: "/" } },
          { cap: "marks:write", sel: { folder: "/" } },
        ],
      },
    });
    const structured = structuredContent(result);
    const url = typeof structured?.url === "string" ? structured.url : undefined;
    const id = typeof structured?.request === "string" ? structured.request : undefined;
    if (!url || !id) throw new ServiceError("gateway", "request_access answered no consent link");
    const rawExpires = typeof structured?.expires === "string" ? Date.parse(structured.expires) : Number.NaN;
    const request: AccessRequest = {
      url,
      request: id,
      expires: Number.isFinite(rawExpires) ? rawExpires : this.now() + 24 * 60 * 60 * 1000,
    };
    this.state.request = request;
    this.state.tools = undefined;
    await this.persist();
    await this.api.tabs.create({ url });
    return request;
  }

  // openApproval reuses the stored consent link and makes no new request.
  async openApproval(): Promise<boolean> {
    const request = this.state.request;
    if (!request) return false;
    await this.api.tabs.create({ url: request.url });
    return true;
  }

  private async mcpRpc(method: string, params: unknown, allowRetry = true): Promise<unknown> {
    await this.initialize();
    const reply = await this.mcpPost({ jsonrpc: "2.0", id: this.nextRequestId(), method, params });
    if (reply.status === 401 && allowRetry) {
      await this.refresh();
      return this.mcpRpc(method, params, false);
    }
    if (reply.status === 401) {
      await this.clearTokens();
      throw new ServiceError("signin-required", "Sign in again", reply.status);
    }
    if (reply.status === 404 && allowRetry) {
      // The session ended: open a new one and send the call once more. lodge
      // refused it before the app saw it.
      this.sessionId = undefined;
      await this.initialize();
      return this.mcpRpc(method, params, false);
    }
    if (reply.status !== 200 || mcpError(reply.body)) {
      throw new ServiceError("gateway", mcpMessage(reply.body) ?? `the gateway answered ${reply.status}`, reply.status);
    }
    return mcpResult(reply.body);
  }

  // callTool calls one tool on the gateway. A connection that fails after the
  // request was sent is not retried, because the app may have run it. A tool
  // that ran and refused the call reports the app's own text.
  async callTool(name: string, args: Record<string, unknown> = {}): Promise<unknown> {
    const result = await this.mcpRpc("tools/call", { name, arguments: args });
    const refusal = toolRefusal(result);
    if (refusal !== undefined) throw new ServiceError("tool", refusal);
    return result;
  }

  // listFolders reads every folder under / for the popup's picker.
  async listFolders(): Promise<string[]> {
    const paths = folderPaths(await this.callTool("marks_list_folders", { folder: "/", recursive: true }));
    return paths.includes("/") ? paths : ["/", ...paths];
  }

  // createBookmark saves one tab. The folder becomes the popup's start next
  // time, saved only after the app accepted the bookmark.
  async createBookmark(input: { url: string; title: string; folder: string }): Promise<string> {
    await this.callTool("marks_create_bookmark", {
      url: input.url,
      title: input.title,
      folder: input.folder,
    });
    this.state.lastFolder = input.folder;
    await this.persist();
    return input.folder;
  }

  // popupState is what the popup needs before a save: whether the sign-in and
  // the host permission are in place, the approvals, and the last folder. The
  // tools are read once, fresh; a failed read keeps the cached list.
  async popupState(): Promise<{ signedIn: boolean; permission: boolean; tools: string[]; lastFolder?: string }> {
    const lastFolder = this.state.lastFolder;
    const cached = this.state.tools ?? [];
    if (!this.state.tokens) return { signedIn: false, permission: false, tools: cached, lastFolder };
    if (!(await this.hasPermission())) {
      return { signedIn: true, permission: false, tools: cached, lastFolder };
    }
    let tools = cached;
    try {
      tools = await this.listTools();
    } catch {
      tools = this.state.tools ?? cached;
    }
    return { signedIn: true, permission: true, tools, lastFolder };
  }

  private async mcpPost(message: unknown): Promise<{ status: number; body: unknown }> {
    const origin = this.state.origin;
    if (!origin) throw new ServiceError("address", "Set lodge's address first");
    const epoch = this.epoch;
    await this.assertOriginPermission(origin);
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      Authorization: `Bearer ${await this.accessToken()}`,
    };
    if (this.sessionId) headers["Mcp-Session-Id"] = this.sessionId;
    let response: HttpResponse;
    try {
      response = await this.fetch(`${origin}/gateway/mcp`, {
        method: "POST",
        headers,
        body: JSON.stringify(message),
      });
    } catch (error) {
      // Not sure whether lodge ran it: never send it twice.
      throw new ServiceError("not-sure", error instanceof Error ? error.message : String(error));
    }
    this.assertCurrent(origin, epoch);
    const session = response.headers.get("Mcp-Session-Id");
    if (session) this.sessionId = session;
    let text: string;
    try {
      text = await response.text();
    } catch (error) {
      // The request was sent and its answer is lost: lodge may have run it.
      // Report the uncertain send, keep the epoch check, and never replay it.
      this.assertCurrent(origin, epoch);
      throw new ServiceError("not-sure", error instanceof Error ? error.message : String(error));
    }
    this.assertCurrent(origin, epoch);
    if (!text.trim()) return { status: response.status, body: undefined };
    const contentType = response.headers.get("Content-Type") ?? "";
    try {
      if (contentType.includes("text/event-stream")) {
        const lines = text
          .split("\n")
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).trim());
        const last = lines.at(-1);
        return { status: response.status, body: last ? JSON.parse(last) : undefined };
      }
      return { status: response.status, body: JSON.parse(text) };
    } catch {
      // A gateway error can answer plain text; the status still reports it.
      return { status: response.status, body: undefined };
    }
  }

  private async clearTokens(): Promise<void> {
    this.state.tokens = undefined;
    await this.persist();
  }

  private async postForm(origin: string, path: string, fields: Record<string, string>): Promise<HttpResponse> {
    if (!origin) throw new ServiceError("address", "Set lodge's address first");
    await this.assertOriginPermission(origin);
    const body = new URLSearchParams();
    for (const [key, value] of Object.entries(fields)) body.set(key, value);
    return this.fetch(`${origin}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: body.toString(),
    });
  }
}
