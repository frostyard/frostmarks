import { describe, expect, it } from "vitest";
import { optionsView } from "./options-state";
import { ExtensionService, type HttpResponse } from "./service";
import { type ExtensionState, READ_TOOL, WRITE_TOOL } from "./state";
import { FakeBrowser, fakeFetch, jsonResponse, type RecordedCall, textResponse } from "./test-support";

const ORIGIN = "https://lodge.example.com:8443";
const REDIRECT = "https://abcdefghijklmnop.chromiumapp.org/";
const CLIENT = { id: "client-1", redirectUri: REDIRECT, origin: ORIGIN };
const REQUEST_URL = `${ORIGIN}/oauth/consent/req-1`;

interface GatewayCall {
  method: string;
  body: Record<string, unknown>;
  headers: Record<string, string>;
}

function rpcCall(call: RecordedCall): GatewayCall {
  let body: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(call.body ?? "{}");
    if (typeof parsed === "object" && parsed !== null) body = parsed as Record<string, unknown>;
  } catch {
    // A form-encoded token request has no JSON-RPC method.
  }
  const headers = (call.init?.headers ?? {}) as Record<string, string>;
  return { method: String(body.method ?? ""), body, headers };
}

function mcpResult(id: unknown, result: unknown): unknown {
  return { jsonrpc: "2.0", id, result };
}

function tools(list: string[]): unknown {
  return { tools: list.map((name) => ({ name })) };
}

async function serviceWith(
  handler: (call: RecordedCall) => Promise<HttpResponse> | HttpResponse,
  now = () => 1_000_000,
) {
  const browser = new FakeBrowser();
  const http = fakeFetch(handler);
  const service = new ExtensionService({ api: browser, fetch: http.fetch, now });
  await service.load();
  service.current.client = CLIENT;
  service.current.origin = ORIGIN;
  service.current.tokens = { access: "access-1", refresh: "refresh-1", expiresAt: 2_000_000 };
  return { browser, service, http };
}

describe("the MCP client", () => {
  it("retries a 401 once after a refresh", async () => {
    let toolsCalls = 0;
    let tokenCalls = 0;
    const { service, http } = await serviceWith((call) => {
      if (call.url.endsWith("/oauth/token")) {
        tokenCalls += 1;
        return jsonResponse(200, { access_token: "access-2", refresh_token: "refresh-2", expires_in: 3600 });
      }
      const rpc = rpcCall(call);
      if (rpc.method === "initialize") {
        return jsonResponse(200, mcpResult(1, { serverInfo: { name: "lodge" } }), { "Mcp-Session-Id": "session-1" });
      }
      if (rpc.method === "notifications/initialized") return textResponse(202, "");
      if (rpc.method === "tools/list") {
        toolsCalls += 1;
        if (toolsCalls === 1) return jsonResponse(401, { error: { message: "expired" } });
        return jsonResponse(200, mcpResult(2, tools([READ_TOOL, WRITE_TOOL])));
      }
      return jsonResponse(500, {});
    });

    const names = await service.listTools();

    expect(names).toEqual([WRITE_TOOL, READ_TOOL]);
    expect(tokenCalls).toBe(1);
    expect(toolsCalls).toBe(2);
    const lastTools = http.calls
      .map(rpcCall)
      .filter((rpc) => rpc.method === "tools/list")
      .at(-1);
    expect(lastTools?.headers.Authorization).toBe("Bearer access-2");
  });

  it("refreshes once when initialize answers 401", async () => {
    let initializeCalls = 0;
    let tokenCalls = 0;
    const { service } = await serviceWith((call) => {
      if (call.url.endsWith("/oauth/token")) {
        tokenCalls += 1;
        return jsonResponse(200, { access_token: "access-2", refresh_token: "refresh-2", expires_in: 3600 });
      }
      const rpc = rpcCall(call);
      if (rpc.method === "initialize") {
        initializeCalls += 1;
        if (initializeCalls === 1) return jsonResponse(401, { error: { message: "expired" } });
        return jsonResponse(200, mcpResult(1, { serverInfo: { name: "lodge" } }), { "Mcp-Session-Id": "session-2" });
      }
      if (rpc.method === "notifications/initialized") return textResponse(202, "");
      return jsonResponse(500, {});
    });

    await service.initialize();

    expect(initializeCalls).toBe(2);
    expect(tokenCalls).toBe(1);
    expect(service.current.tokens?.access).toBe("access-2");
  });

  it("signs out when initialize answers 401 twice", async () => {
    let initializeCalls = 0;
    let tokenCalls = 0;
    const { service } = await serviceWith((call) => {
      if (call.url.endsWith("/oauth/token")) {
        tokenCalls += 1;
        return jsonResponse(200, { access_token: "access-2", refresh_token: "refresh-2", expires_in: 3600 });
      }
      const rpc = rpcCall(call);
      if (rpc.method === "initialize") {
        initializeCalls += 1;
        return jsonResponse(401, { error: { message: "expired" } });
      }
      return jsonResponse(500, {});
    });

    await expect(service.initialize()).rejects.toMatchObject({ code: "signin-required" });

    expect(initializeCalls).toBe(2);
    expect(tokenCalls).toBe(1);
    expect(service.current.tokens).toBeUndefined();
  });

  it("does not retry a failure after the request was sent", async () => {
    let toolsCalls = 0;
    const { service, http } = await serviceWith((call) => {
      const rpc = rpcCall(call);
      if (rpc.method === "initialize") {
        return jsonResponse(200, mcpResult(1, { serverInfo: { name: "lodge" } }), { "Mcp-Session-Id": "session-1" });
      }
      if (rpc.method === "notifications/initialized") return textResponse(202, "");
      if (rpc.method === "tools/list") {
        toolsCalls += 1;
        throw new Error("connection reset");
      }
      return jsonResponse(500, {});
    });

    await expect(service.listTools()).rejects.toMatchObject({ code: "not-sure" });
    expect(toolsCalls).toBe(1);
    expect(http.calls.filter((call) => rpcCall(call).method === "tools/list")).toHaveLength(1);
  });

  it("opens a new session on a 404 and retries once", async () => {
    let initializeCalls = 0;
    let toolsCalls = 0;
    const { service, http } = await serviceWith((call) => {
      const rpc = rpcCall(call);
      if (rpc.method === "initialize") {
        initializeCalls += 1;
        return jsonResponse(200, mcpResult(1, { serverInfo: { name: "lodge" } }), {
          "Mcp-Session-Id": `session-${initializeCalls}`,
        });
      }
      if (rpc.method === "notifications/initialized") return textResponse(202, "");
      if (rpc.method === "tools/list") {
        toolsCalls += 1;
        if (toolsCalls === 1) return jsonResponse(404, { error: { message: "no session" } });
        return jsonResponse(200, mcpResult(2, tools([READ_TOOL])));
      }
      return jsonResponse(500, {});
    });

    const names = await service.listTools();

    expect(names).toEqual([READ_TOOL]);
    expect(initializeCalls).toBe(2);
    expect(toolsCalls).toBe(2);
    expect(http.calls.map(rpcCall).filter((rpc) => rpc.method === "initialize")).toHaveLength(2);
  });

  it("parses an event-stream answer", async () => {
    const { service } = await serviceWith((call) => {
      const rpc = rpcCall(call);
      if (rpc.method === "initialize") {
        return jsonResponse(200, mcpResult(1, { serverInfo: { name: "lodge" } }), { "Mcp-Session-Id": "session-1" });
      }
      if (rpc.method === "notifications/initialized") return textResponse(202, "");
      if (rpc.method === "tools/list") {
        const data = JSON.stringify(mcpResult(2, tools([WRITE_TOOL])));
        return textResponse(200, `event: message\ndata: ${data}\n\n`, { "Content-Type": "text/event-stream" });
      }
      return jsonResponse(500, {});
    });

    await expect(service.listTools()).resolves.toEqual([WRITE_TOOL]);
  });
});

describe("the access request", () => {
  it("passes the consent link only to tabs.create and never fetches it", async () => {
    const { service, browser, http } = await serviceWith((call) => {
      const rpc = rpcCall(call);
      if (rpc.method === "initialize") {
        return jsonResponse(200, mcpResult(1, { serverInfo: { name: "lodge" } }), { "Mcp-Session-Id": "session-1" });
      }
      if (rpc.method === "notifications/initialized") return textResponse(202, "");
      if (rpc.method === "tools/call") {
        return jsonResponse(
          200,
          mcpResult(2, {
            structuredContent: {
              request: "req-1",
              url: REQUEST_URL,
              expires: new Date(1_100_000).toISOString(),
            },
          }),
        );
      }
      return jsonResponse(500, {});
    });

    const request = await service.requestAccess();

    expect(request.url).toBe(REQUEST_URL);
    expect(request.expires).toBe(1_100_000);
    expect(browser.openedTabs).toEqual([REQUEST_URL]);
    expect(http.calls.some((call) => call.url === REQUEST_URL)).toBe(false);
    const accessCall = http.calls.map(rpcCall).find((rpc) => rpc.method === "tools/call");
    expect(accessCall?.body.params).toMatchObject({
      name: "request_access",
      arguments: {
        app: "marks",
        items: [
          { cap: "marks:read", sel: { folder: "/" } },
          { cap: "marks:write", sel: { folder: "/" } },
        ],
      },
    });
  });

  it("opens the stored link again for Open approval page", async () => {
    const { service, browser, http } = await serviceWith(() => jsonResponse(500, {}));
    service.current.request = { url: REQUEST_URL, request: "req-1", expires: 2_000_000 };

    await expect(service.openApproval()).resolves.toBe(true);

    expect(browser.openedTabs).toEqual([REQUEST_URL]);
    expect(http.calls).toHaveLength(0);
  });

  it("does not poll while a delayed approval is pending and refreshes once when the page reopens", async () => {
    let approved = false;
    let toolsCalls = 0;
    const { service } = await serviceWith((call) => {
      const rpc = rpcCall(call);
      if (rpc.method === "initialize") {
        return jsonResponse(200, mcpResult(1, { serverInfo: { name: "lodge" } }), { "Mcp-Session-Id": "session-1" });
      }
      if (rpc.method === "notifications/initialized") return textResponse(202, "");
      if (rpc.method === "tools/call") {
        return jsonResponse(
          200,
          mcpResult(2, {
            structuredContent: { request: "req-1", url: REQUEST_URL, expires: new Date(2_000_000).toISOString() },
          }),
        );
      }
      if (rpc.method === "tools/list") {
        toolsCalls += 1;
        return jsonResponse(200, mcpResult(2, tools(approved ? [READ_TOOL, WRITE_TOOL] : ["request_access"])));
      }
      return jsonResponse(500, {});
    });

    // The admin has not decided: request_access answers a pending link and the
    // tool list is not read.
    const request = await service.requestAccess();
    expect(request.request).toBe("req-1");
    const pending = optionsView({ state: service.current, now: 1_000_000, permission: true });
    expect(pending.kind).toBe("waiting");

    // A genuinely delayed decision: no tools/list for a while.
    await new Promise((done) => setTimeout(done, 25));
    expect(toolsCalls).toBe(0);
    expect(optionsView({ state: service.current, now: 1_000_000, permission: true }).kind).toBe("waiting");

    // The admin approves; a user who reopens the page reads the list once.
    approved = true;
    const names = await service.refreshOnOpen();
    expect(names).toEqual([WRITE_TOOL, READ_TOOL]);
    expect(toolsCalls).toBe(1);
    expect(optionsView({ state: service.current, now: 1_000_000, permission: true }).kind).toBe("ready");
  });

  it("keeps the state at Waiting before expiry and Request expired after it", () => {
    const state: ExtensionState = {
      version: 1,
      origin: ORIGIN,
      tokens: { access: "a", refresh: "r", expiresAt: 2_000_000 },
      request: { url: REQUEST_URL, request: "req-1", expires: 1_000_000 },
    };
    expect(optionsView({ state, now: 999_999, permission: true }).kind).toBe("waiting");
    expect(optionsView({ state, now: 1_000_000, permission: true }).kind).toBe("expired");
  });
});

describe("the MCP session's connection", () => {
  it("forgets the session on Sign out", async () => {
    let initializeCalls = 0;
    const { service } = await serviceWith((call) => {
      const rpc = rpcCall(call);
      if (rpc.method === "initialize") {
        initializeCalls += 1;
        return jsonResponse(200, mcpResult(1, { serverInfo: { name: "lodge" } }), {
          "Mcp-Session-Id": `session-${initializeCalls}`,
        });
      }
      if (rpc.method === "notifications/initialized") return textResponse(202, "");
      if (rpc.method === "tools/list") return jsonResponse(200, mcpResult(2, tools([READ_TOOL])));
      return jsonResponse(500, {});
    });
    await service.listTools();
    expect(initializeCalls).toBe(1);

    await service.signOut();
    service.current.tokens = { access: "a", refresh: "r", expiresAt: 2_000_000 };
    await service.initialize();

    expect(initializeCalls).toBe(2);
  });
  it("forgets the session when the address changes", async () => {
    let initializeCalls = 0;
    const { service } = await serviceWith((call) => {
      const rpc = rpcCall(call);
      if (rpc.method === "initialize") {
        initializeCalls += 1;
        return jsonResponse(200, mcpResult(1, { serverInfo: { name: "lodge" } }), {
          "Mcp-Session-Id": `session-${initializeCalls}`,
        });
      }
      if (rpc.method === "notifications/initialized") return textResponse(202, "");
      if (rpc.method === "tools/list") return jsonResponse(200, mcpResult(2, tools([READ_TOOL])));
      return jsonResponse(500, {});
    });
    await service.listTools();
    expect(initializeCalls).toBe(1);

    await service.setAddress("https://other.example.com");
    service.current.tokens = { access: "a", refresh: "r", expiresAt: 2_000_000 };
    await service.initialize();

    expect(initializeCalls).toBe(2);
  });
  it("leaves no session when the initialized notification fails", async () => {
    let initializeCalls = 0;
    const { service } = await serviceWith((call) => {
      const rpc = rpcCall(call);
      if (rpc.method === "initialize") {
        initializeCalls += 1;
        return jsonResponse(200, mcpResult(1, { serverInfo: { name: "lodge" } }), { "Mcp-Session-Id": "session-1" });
      }
      if (rpc.method === "notifications/initialized") return textResponse(500, "no");
      return jsonResponse(500, {});
    });

    await expect(service.initialize()).rejects.toMatchObject({ code: "session-failed" });
    await expect(service.initialize()).rejects.toMatchObject({ code: "session-failed" });

    expect(initializeCalls).toBe(2);
  });
  it("discards an initialization that finishes after Sign out", async () => {
    let initializeCalls = 0;
    let firstHandshake = true;
    let finish: () => void = () => undefined;
    let markStarted: () => void = () => undefined;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    const { service } = await serviceWith((call) => {
      const rpc = rpcCall(call);
      if (rpc.method === "initialize") {
        initializeCalls += 1;
        return jsonResponse(200, mcpResult(1, { serverInfo: { name: "lodge" } }), {
          "Mcp-Session-Id": `session-${initializeCalls}`,
        });
      }
      if (rpc.method === "notifications/initialized") {
        if (!firstHandshake) return textResponse(202, "");
        firstHandshake = false;
        return new Promise((resolve) => {
          finish = () => resolve(textResponse(202, ""));
          markStarted();
        });
      }
      return jsonResponse(500, {});
    });

    const opening = service.initialize();
    await started;
    await service.signOut();
    finish();

    await expect(opening).rejects.toMatchObject({ code: "stale" });
    service.current.tokens = { access: "a", refresh: "r", expiresAt: 2_000_000 };
    await service.initialize();
    expect(initializeCalls).toBe(2);
  });
});
