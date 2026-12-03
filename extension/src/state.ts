// The extension's storage model. Everything lives in the local storage area
// (never the synced one), in one document, so a lost or restarted worker
// resumes at the first setup step that is not done (design/browser-extension.md).
export const STORAGE_KEY = "frostmarks.extension";

export interface Tokens {
  access: string;
  refresh: string;
  expiresAt: number;
}

export interface Client {
  id: string;
  redirectUri: string;
  origin: string;
  // registeredAt is when this extension registered the client; everBound is
  // true once a sign-in bound it, so only a known never-bound client is
  // retired after lodge's 24-hour window.
  registeredAt?: number;
  everBound?: boolean;
}

export interface AccessRequest {
  url: string;
  request: string;
  expires: number;
}

export type SetupStep = "address" | "register" | "signin" | "access" | "tools";

export interface ExtensionState {
  version: 1;
  origin?: string;
  redirectUri?: string;
  client?: Client;
  tokens?: Tokens;
  request?: AccessRequest;
  tools?: string[];
  // lastFolder is the folder the popup saved into last, in the local area.
  lastFolder?: string;
}

export function emptyState(): ExtensionState {
  return { version: 1 };
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// stateFromStorage accepts only the fields the extension writes, so a
// damaged or foreign document starts setup again instead of failing later.
export function stateFromStorage(value: unknown): ExtensionState {
  if (!isRecord(value) || value.version !== 1) return emptyState();
  const state = emptyState();
  if (typeof value.origin === "string") state.origin = value.origin;
  if (typeof value.redirectUri === "string") state.redirectUri = value.redirectUri;
  if (isRecord(value.client) && typeof value.client.id === "string") {
    const { id, redirectUri, origin } = value.client;
    if (typeof redirectUri === "string" && typeof origin === "string") {
      const client: Client = { id, redirectUri, origin };
      if (typeof value.client.registeredAt === "number") client.registeredAt = value.client.registeredAt;
      if (typeof value.client.everBound === "boolean") client.everBound = value.client.everBound;
      state.client = client;
    }
  }
  if (isRecord(value.tokens)) {
    const { access, refresh, expiresAt } = value.tokens;
    if (typeof access === "string" && typeof refresh === "string" && typeof expiresAt === "number") {
      state.tokens = { access, refresh, expiresAt };
    }
  }
  if (isRecord(value.request)) {
    const { url, request, expires } = value.request;
    if (typeof url === "string" && typeof request === "string" && typeof expires === "number") {
      state.request = { url, request, expires };
    }
  }
  if (Array.isArray(value.tools) && value.tools.every((tool) => typeof tool === "string")) {
    state.tools = [...value.tools];
  }
  if (typeof value.lastFolder === "string") state.lastFolder = value.lastFolder;
  return state;
}

// setupStep is the first step not done: address, register, sign in, the
// access request, then the tool list.
export function setupStep(state: ExtensionState): SetupStep {
  if (!state.origin) return "address";
  if (!state.client || state.client.origin !== state.origin) return "register";
  if (!state.tokens) return "signin";
  if (!state.request) return "access";
  return "tools";
}

export function clientMatches(client: Client | undefined, origin: string, redirectUri: string): boolean {
  return client !== undefined && client.origin === origin && client.redirectUri === redirectUri;
}

export const READ_TOOL = "marks_list_folders";
export const WRITE_TOOL = "marks_create_bookmark";
