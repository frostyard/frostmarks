import { describe, expect, it, vi } from "vitest";
import type { BrowserApi } from "./browser";
import { type ExtensionState, READ_TOOL, STORAGE_KEY, WRITE_TOOL } from "./state";
import { FakeBrowser, fakeFetch, jsonResponse, textResponse } from "./test-support";

const ORIGIN = "https://lodge.example.com:8443";
const REDIRECT = "https://abcdefghijklmnop.chromiumapp.org/";
const REQUEST_URL = `${ORIGIN}/oauth/consent/req-1`;

interface Reply {
  ok?: boolean;
  tools?: string[];
  state?: ExtensionState;
}

function serviceState(): ExtensionState {
  return {
    version: 1,
    origin: ORIGIN,
    redirectUri: REDIRECT,
    client: { id: "client-1", redirectUri: REDIRECT, origin: ORIGIN, registeredAt: 1, everBound: true },
    tokens: { access: "access-1", refresh: "refresh-1", expiresAt: Date.now() + 3_600_000 },
  };
}

function rpc(body: string | undefined): Record<string, unknown> {
  try {
    return JSON.parse(body ?? "{}") as Record<string, unknown>;
  } catch {
    return {};
  }
}

// Drive the real background module through its runtime.onMessage listener, as
// the options page does. The service's default fetch reads globalThis.fetch,
// so the fake stays installed for the whole test.
describe("the options page's message path", () => {
  it("keeps a pending request waiting with no polls, then lists once on Check again and on reopen", async () => {
    let approved = false;
    let toolsCalls = 0;
    let failTools = false;
    const browser = new FakeBrowser();
    await browser.storage["local"].set({ [STORAGE_KEY]: serviceState() });
    const http = fakeFetch((call) => {
      if (!call.url.endsWith("/gateway/mcp")) return jsonResponse(404, {});
      const body = rpc(call.body);
      const method = String(body.method ?? "");
      if (method === "initialize") {
        return jsonResponse(
          200,
          { jsonrpc: "2.0", id: body.id, result: { serverInfo: { name: "lodge" } } },
          {
            "Mcp-Session-Id": "session-1",
          },
        );
      }
      if (method === "notifications/initialized") return textResponse(202, "");
      if (method === "tools/list") {
        toolsCalls += 1;
        if (failTools) throw new Error("gateway down");
        const names = approved ? [READ_TOOL, WRITE_TOOL] : ["request_access"];
        return jsonResponse(200, { jsonrpc: "2.0", id: body.id, result: { tools: names.map((name) => ({ name })) } });
      }
      if (method === "tools/call") {
        return jsonResponse(200, {
          jsonrpc: "2.0",
          id: body.id,
          result: {
            structuredContent: { request: "req-1", url: REQUEST_URL, expires: new Date(2_000_000).toISOString() },
          },
        });
      }
      return jsonResponse(500, {});
    });

    (globalThis as { browser?: BrowserApi }).browser = browser;
    const originalFetch = globalThis.fetch;
    globalThis.fetch = ((url: string, init?: RequestInit) => http.fetch(url, init)) as typeof fetch;
    vi.resetModules();
    try {
      await import("./background");
      const listener = browser.listeners[0] as (
        message: unknown,
        sender: unknown,
        send: (reply: unknown) => void,
      ) => boolean;
      const send = (message: unknown): Promise<Reply> =>
        new Promise((resolve) => {
          listener(message, {}, (reply) => resolve(reply as Reply));
        });

      const opened = await send({ op: "openOptions" });
      expect(opened.ok).toBe(true);
      expect(toolsCalls).toBe(1);
      expect(opened.state?.tools).toEqual(["request_access"]);

      const access = await send({ op: "requestAccess" });
      expect(access.ok).toBe(true);
      expect(browser.openedTabs).toEqual([REQUEST_URL]);
      await new Promise((done) => setTimeout(done, 20));
      expect(toolsCalls).toBe(1);

      approved = true;
      const checked = await send({ op: "checkTools" });
      expect(checked.ok).toBe(true);
      expect(toolsCalls).toBe(2);
      expect(checked.state?.tools).toEqual([WRITE_TOOL, READ_TOOL]);

      const reopened = await send({ op: "openOptions" });
      expect(reopened.ok).toBe(true);
      expect(toolsCalls).toBe(3);
      expect(reopened.state?.tools).toEqual([WRITE_TOOL, READ_TOOL]);

      failTools = true;
      const failed = await send({ op: "openOptions" });
      expect(failed.ok).toBe(false);
      const cached = await send({ op: "load" });
      expect(cached.ok).toBe(true);
      expect(cached.state?.tools).toEqual([WRITE_TOOL, READ_TOOL]);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("refuses a save with no folder before any call", async () => {
    const browser = new FakeBrowser();
    await browser.storage["local"].set({ [STORAGE_KEY]: serviceState() });
    const http = fakeFetch(() => jsonResponse(500, {}));
    (globalThis as { browser?: BrowserApi }).browser = browser;
    const originalFetch = globalThis.fetch;
    globalThis.fetch = ((url: string, init?: RequestInit) => http.fetch(url, init)) as typeof fetch;
    vi.resetModules();
    try {
      await import("./background");
      const listener = browser.listeners[0] as (
        message: unknown,
        sender: unknown,
        send: (reply: unknown) => void,
      ) => boolean;
      const send = (message: unknown): Promise<Reply> =>
        new Promise((resolve) => {
          listener(message, {}, (reply) => resolve(reply as Reply));
        });

      const refused = await send({ op: "saveBookmark", url: "https://example.com/a", title: "A", folder: "" });
      expect(refused).toMatchObject({ ok: false, code: "message", message: "no bookmark" });
      // A refused save reaches no gateway call and no socket.
      expect(http.calls).toHaveLength(0);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
