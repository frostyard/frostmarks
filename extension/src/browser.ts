// The browser APIs the extension uses, narrowed to what one source needs for
// both Firefox (browser.*) and Chromium (chrome.*, promise-returning).
export interface StorageArea {
  get(keys: string | string[] | null): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string | string[]): Promise<void>;
}

export interface PermissionsRequest {
  origins?: string[];
  permissions?: string[];
}

export interface TabInfo {
  url?: string;
  title?: string;
}

export interface BrowserApi {
  storage: { local: StorageArea };
  permissions: {
    contains(permissions: PermissionsRequest): Promise<boolean>;
    request(permissions: PermissionsRequest): Promise<boolean>;
    remove(permissions: PermissionsRequest): Promise<boolean>;
  };
  identity: {
    getRedirectURL(): string;
    launchWebAuthFlow(details: { url: string; interactive?: boolean }): Promise<string | undefined>;
  };
  tabs: {
    create(properties: { url: string; active?: boolean }): Promise<unknown>;
    // The popup reads only the active tab's URL and title, which the user's
    // click grants through the activeTab permission.
    query(query: { active?: boolean; currentWindow?: boolean }): Promise<TabInfo[]>;
  };
  runtime: {
    getURL(path: string): string;
    sendMessage(message: unknown): Promise<unknown>;
    onInstalled?: { addListener(listener: () => void): void };
    onStartup?: { addListener(listener: () => void): void };
    onMessage: {
      addListener(
        listener: (message: unknown, sender: unknown, sendResponse: (response: unknown) => void) => boolean | undefined,
      ): void;
    };
  };
}

export function browserApi(): BrowserApi {
  const globals = globalThis as { browser?: BrowserApi; chrome?: BrowserApi };
  const api = globals.browser ?? globals.chrome;
  if (!api) throw new Error("no browser extension API");
  return api;
}
