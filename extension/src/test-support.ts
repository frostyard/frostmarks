import type { BrowserApi, PermissionsRequest, StorageArea, TabInfo } from "./browser";
import type { FetchLike, HttpResponse } from "./service";
export class FakeStorageArea implements StorageArea {
  readonly data: Record<string, unknown> = {};
  readonly writes: Record<string, unknown>[] = [];
  readonly removals: string[] = [];
  async get(keys: string | string[] | null): Promise<Record<string, unknown>> {
    const wanted = keys === null ? Object.keys(this.data) : typeof keys === "string" ? [keys] : keys;
    const got: Record<string, unknown> = {};
    for (const key of wanted) {
      if (key in this.data) got[key] = structuredClone(this.data[key]);
    }
    return got;
  }
  async set(items: Record<string, unknown>): Promise<void> {
    this.writes.push(structuredClone(items));
    for (const [key, value] of Object.entries(items)) this.data[key] = structuredClone(value);
  }
  async remove(keys: string | string[]): Promise<void> {
    const list = typeof keys === "string" ? [keys] : keys;
    this.removals.push(...list);
    for (const key of list) delete this.data[key];
  }
}
export class FakeBrowser implements BrowserApi {
  readonly storage = { local: new FakeStorageArea() };
  granted = true;
  permissionRequests = 0;
  permissionRemovals: string[][] = [];
  redirectUri = "https://abcdefghijklmnop.chromiumapp.org/";
  authFlow: (url: string) => Promise<string | undefined>;
  readonly openedTabs: string[] = [];
  // queriedTabs is the active tab the popup reads.
  queriedTabs: TabInfo[] = [];
  readonly listeners: unknown[] = [];
  readonly permissions = {
    contains: async (_request: PermissionsRequest): Promise<boolean> => this.granted,
    request: async (_request: PermissionsRequest): Promise<boolean> => {
      this.permissionRequests += 1;
      return this.granted;
    },
    remove: async (request: PermissionsRequest): Promise<boolean> => {
      this.permissionRemovals.push(request.origins ?? []);
      return true;
    },
  };
  readonly identity = {
    getRedirectURL: (): string => this.redirectUri,
    launchWebAuthFlow: (details: { url: string }): Promise<string | undefined> => this.authFlow(details.url),
  };
  readonly tabs = {
    create: async (properties: { url: string }): Promise<unknown> => {
      this.openedTabs.push(properties.url);
      return { id: this.openedTabs.length };
    },
    query: async (_query: { active?: boolean; currentWindow?: boolean }): Promise<TabInfo[]> => this.queriedTabs,
  };
  readonly runtime = {
    getURL: (path: string): string => `moz-extension://fixed/${path}`,
    onMessage: {
      addListener: (listener: unknown): void => {
        this.listeners.push(listener);
      },
    },
    sendMessage: async (): Promise<unknown> => undefined,
  };
  constructor() {
    // A browser's web-auth flow echoes the request's state in its redirect.
    this.authFlow = async (url: string) => {
      const state = new URL(url).searchParams.get("state") ?? "";
      return `${this.redirectUri}?code=test-code&state=${encodeURIComponent(state)}`;
    };
  }
}
export interface RecordedCall {
  url: string;
  init?: RequestInit;
  body?: string;
}
export function jsonResponse(status: number, body: unknown, headers: Record<string, string> = {}): HttpResponse {
  return textResponse(status, JSON.stringify(body), headers);
}
export function textResponse(status: number, text: string, headers: Record<string, string> = {}): HttpResponse {
  const lowered = new Map(Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value]));
  return {
    status,
    headers: { get: (name: string) => lowered.get(name.toLowerCase()) ?? null },
    text: async () => text,
  };
}
export function fakeFetch(handler: (call: RecordedCall) => Promise<HttpResponse> | HttpResponse): {
  fetch: FetchLike;
  calls: RecordedCall[];
} {
  const calls: RecordedCall[] = [];
  const fetch: FetchLike = async (url, init) => {
    const call: RecordedCall = { url, init, body: typeof init?.body === "string" ? init.body : undefined };
    calls.push(call);
    return await handler(call);
  };
  return { fetch, calls };
}
