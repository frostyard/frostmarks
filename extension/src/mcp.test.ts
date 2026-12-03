import { describe, expect, it } from "vitest";
import { ExtensionService, type HttpResponse } from "./service";
import { READ_TOOL, WRITE_TOOL } from "./state";
import { FakeBrowser, fakeFetch, jsonResponse, type RecordedCall, textResponse } from "./test-support";

const ORIGIN = "https://lodge.example.com:8443";
const REDIRECT = "https://abcdefghijklmnop.chromiumapp.org/";
const CLIENT = { id: "client-1", redirectUri: REDIRECT, origin: ORIGIN };
const REQUEST_URL = `${ORIGIN}/oauth/consent/req-1`;

interface GatewayCall {
  method: string;
  id: unknown;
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
  return { method: String(body.method ?? ""), id: body.id, body, headers };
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

function handshake(call: RecordedCall, session = "session-1"): HttpResponse | undefined {
  const rpc = rpcCall(call);
  if (rpc.method === "initialize") {
    return jsonResponse(200, mcpResult(1, { serverInfo: { name: "lodge" } }), { "Mcp-Session-Id": session });
  }
  if (rpc.method === "notifications/initialized") return textResponse(202, "");
  return undefined;
}

describe("the MCP handshake and calls", () => {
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
    const { service } = await serviceWith((call) => {
      if (call.url.endsWith("/oauth/token")) {
        return jsonResponse(200, { access_token: "access-2", refresh_token: "refresh-2", expires_in: 3600 });
      }
      if (rpcCall(call).method === "initialize") {
        initializeCalls += 1;
        return jsonResponse(401, { error: { message: "expired" } });
      }
      return jsonResponse(500, {});
    });

    await expect(service.initialize()).rejects.toMatchObject({ code: "signin-required" });
    expect(initializeCalls).toBe(2);
    expect(service.current.tokens).toBeUndefined();
  });

  it("retries a 401 once after a refresh", async () => {
    let toolsCalls = 0;
    const { service } = await serviceWith((call) => {
      if (call.url.endsWith("/oauth/token")) {
        return jsonResponse(200, { access_token: "access-2", refresh_token: "refresh-2", expires_in: 3600 });
      }
      const opened = handshake(call);
      if (opened) return opened;
      if (rpcCall(call).method === "tools/list") {
        toolsCalls += 1;
        if (toolsCalls === 1) return jsonResponse(401, { error: { message: "expired" } });
        return jsonResponse(200, mcpResult(2, tools([READ_TOOL, WRITE_TOOL])));
      }
      return jsonResponse(500, {});
    });

    expect(await service.listTools()).toEqual([WRITE_TOOL, READ_TOOL]);
    expect(toolsCalls).toBe(2);
  });

  it("does not retry a failure after the request was sent", async () => {
    let toolsCalls = 0;
    const { service } = await serviceWith((call) => {
      const opened = handshake(call);
      if (opened) return opened;
      if (rpcCall(call).method === "tools/list") {
        toolsCalls += 1;
        throw new Error("connection reset");
      }
      return jsonResponse(500, {});
    });

    await expect(service.listTools()).rejects.toMatchObject({ code: "not-sure" });
    expect(toolsCalls).toBe(1);
  });

  it("opens a new session on a 404 and retries once", async () => {
    let initializeCalls = 0;
    let toolsCalls = 0;
    const { service } = await serviceWith((call) => {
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

    expect(await service.listTools()).toEqual([READ_TOOL]);
    expect(initializeCalls).toBe(2);
    expect(toolsCalls).toBe(2);
  });

  it("parses an event-stream answer", async () => {
    const { service } = await serviceWith((call) => {
      const opened = handshake(call);
      if (opened) return opened;
      if (rpcCall(call).method === "tools/list") {
        const data = JSON.stringify(mcpResult(2, tools([WRITE_TOOL])));
        return textResponse(200, `event: message\ndata: ${data}\n\n`, { "Content-Type": "text/event-stream" });
      }
      return jsonResponse(500, {});
    });

    await expect(service.listTools()).resolves.toEqual([WRITE_TOOL]);
  });

  it("gives every transmitted request a unique id, retries included", async () => {
    let initializeCalls = 0;
    let toolsCalls = 0;
    const { service, http } = await serviceWith((call) => {
      if (call.url.endsWith("/oauth/token")) {
        return jsonResponse(200, { access_token: "access-2", refresh_token: "refresh-2", expires_in: 3600 });
      }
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
        if (toolsCalls === 1) return jsonResponse(401, { error: { message: "expired" } });
        return jsonResponse(200, mcpResult(2, tools([READ_TOOL])));
      }
      if (rpc.method === "tools/call") return jsonResponse(200, mcpResult(3, { content: [] }));
      return jsonResponse(500, {});
    });

    await Promise.all([service.listTools(), service.callTool("marks_list_folders")]);

    const ids = http.calls
      .map(rpcCall)
      .filter((rpc) => rpc.method !== "" && rpc.method !== "notifications/initialized")
      .map((rpc) => rpc.id);
    expect(ids.length).toBeGreaterThanOrEqual(4);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe("the MCP permission gate", () => {
  it("keeps the tokens and sends nothing when permission is lost", async () => {
    const { service, browser, http } = await serviceWith((call) => {
      const opened = handshake(call);
      if (opened) return opened;
      if (rpcCall(call).method === "tools/list") return jsonResponse(200, mcpResult(2, tools([READ_TOOL])));
      return jsonResponse(500, {});
    });
    await service.listTools();
    const before = http.calls.length;
    browser.granted = false;

    await expect(service.callTool("marks_list_folders")).rejects.toMatchObject({ code: "needs-permission" });

    expect(http.calls.length).toBe(before);
    expect(service.current.tokens?.refresh).toBe("refresh-1");
  });

  it("checks permission again before a retried request", async () => {
    let tokenCalls = 0;
    const { service, browser } = await serviceWith((call) => {
      if (call.url.endsWith("/oauth/token")) {
        tokenCalls += 1;
        return jsonResponse(200, { access_token: "access-2", refresh_token: "refresh-2", expires_in: 3600 });
      }
      const opened = handshake(call);
      if (opened) return opened;
      if (rpcCall(call).method === "tools/list") {
        browser.granted = false;
        return jsonResponse(401, { error: { message: "expired" } });
      }
      return jsonResponse(500, {});
    });

    await expect(service.listTools()).rejects.toMatchObject({ code: "needs-permission" });
    expect(tokenCalls).toBe(0);
    expect(service.current.tokens?.refresh).toBe("refresh-1");
  });
});

describe("the access request", () => {
  it("passes the consent link only to tabs.create and never fetches it", async () => {
    const { service, browser, http } = await serviceWith((call) => {
      const opened = handshake(call);
      if (opened) return opened;
      if (rpcCall(call).method === "tools/call") {
        return jsonResponse(
          200,
          mcpResult(2, {
            structuredContent: { request: "req-1", url: REQUEST_URL, expires: new Date(1_100_000).toISOString() },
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

  it("reuses the stored link for the approval tab and makes no request", async () => {
    const { service, browser, http } = await serviceWith(() => jsonResponse(500, {}));
    service.current.request = { url: REQUEST_URL, request: "req-1", expires: 2_000_000 };

    await expect(service.openApproval()).resolves.toBe(true);
    expect(browser.openedTabs).toEqual([REQUEST_URL]);
    expect(http.calls).toHaveLength(0);
  });

  it("does not poll while a delayed approval is pending, then refreshes once", async () => {
    let approved = false;
    let toolsCalls = 0;
    const { service } = await serviceWith((call) => {
      const opened = handshake(call);
      if (opened) return opened;
      const rpc = rpcCall(call);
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

    await service.requestAccess();
    await new Promise((done) => setTimeout(done, 25));
    expect(toolsCalls).toBe(0);

    approved = true;
    const names = await service.checkTools();
    expect(names).toEqual([WRITE_TOOL, READ_TOOL]);
    expect(toolsCalls).toBe(1);
  });
});

describe("the session's connection", () => {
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

describe("the popup's tools", () => {
  function toolCall(name: string, result: unknown): (call: RecordedCall) => HttpResponse {
    return (call) => {
      const opened = handshake(call);
      if (opened) return opened;
      const rpc = rpcCall(call);
      if (rpc.method !== "tools/call") return jsonResponse(500, {});
      const params = rpc.body.params as { name?: string } | undefined;
      if (params?.name !== name) return jsonResponse(500, {});
      return jsonResponse(200, mcpResult(2, result));
    };
  }

  it("lists every folder under / recursively, with / always in the list", async () => {
    const { service, http } = await serviceWith((call) => {
      const opened = handshake(call);
      if (opened) return opened;
      const rpc = rpcCall(call);
      if (rpc.method !== "tools/call") return jsonResponse(500, {});
      expect(rpc.body.params).toMatchObject({
        name: "marks_list_folders",
        arguments: { folder: "/", recursive: true },
      });
      return jsonResponse(
        200,
        mcpResult(2, { structuredContent: { folders: [{ path: "/work" }, { path: "/work/deep" }] } }),
      );
    });

    expect(await service.listFolders()).toEqual(["/", "/work", "/work/deep"]);
    expect(http.calls.some((call) => call.url.endsWith("/oauth/token"))).toBe(false);
  });

  it("sends url, title and folder to marks_create_bookmark and keeps the folder", async () => {
    const { service, http } = await serviceWith(
      toolCall("marks_create_bookmark", { structuredContent: { bookmark: { folder: "/work" } } }),
    );

    expect(await service.createBookmark({ url: "https://example.com/a", title: "A", folder: "/work" })).toBe("/work");
    expect(service.current.lastFolder).toBe("/work");
    const call = http.calls.find((recorded) => rpcCall(recorded).method === "tools/call");
    expect(call).toBeDefined();
    expect(rpcCall(call as RecordedCall).body.params).toMatchObject({
      name: "marks_create_bookmark",
      arguments: { url: "https://example.com/a", title: "A", folder: "/work" },
    });
  });

  it("keeps the last used folder in the local storage area", async () => {
    const { service, browser, http } = await serviceWith(
      toolCall("marks_create_bookmark", { structuredContent: { bookmark: { folder: "/work" } } }),
    );
    await service.createBookmark({ url: "https://example.com/a", title: "A", folder: "/work" });

    // A restarted worker reads the folder the popup should start on.
    const reopened = new ExtensionService({ api: browser, fetch: http.fetch, now: () => 1_000_000 });
    await reopened.load();
    expect(reopened.current.lastFolder).toBe("/work");
  });

  it("maps a failed answer-body read to not-sure and sends the call once", async () => {
    const { service, http } = await serviceWith((call) => {
      const opened = handshake(call);
      if (opened) return opened;
      if (rpcCall(call).method !== "tools/call") return jsonResponse(500, {});
      return {
        status: 200,
        headers: { get: () => null },
        text: async () => {
          throw new Error("connection reset while reading the body");
        },
      };
    });

    await expect(
      service.createBookmark({ url: "https://example.com/a", title: "A", folder: "/work" }),
    ).rejects.toMatchObject({ code: "not-sure" });
    // One write, never a replay, and no state written from the lost answer.
    expect(http.calls.filter((call) => rpcCall(call).method === "tools/call")).toHaveLength(1);
    expect(service.current.lastFolder).toBeUndefined();
    expect(service.current.origin).toBe(ORIGIN);
    expect(service.current.tokens?.access).toBe("access-1");
  });

  it("discards a lost answer body after Sign out instead of reporting it", async () => {
    let finish: (error: Error) => void = () => undefined;
    let started: () => void = () => undefined;
    const reading = new Promise<void>((resolve) => {
      started = resolve;
    });
    const { service, http } = await serviceWith((call) => {
      const opened = handshake(call);
      if (opened) return opened;
      if (rpcCall(call).method !== "tools/call") return jsonResponse(500, {});
      return {
        status: 200,
        headers: { get: () => null },
        text: () => {
          started();
          return new Promise<string>((_resolve, reject) => {
            finish = reject;
          });
        },
      };
    });

    const saving = service.createBookmark({ url: "https://example.com/a", title: "A", folder: "/work" });
    await reading;
    await service.signOut();
    finish(new Error("connection reset while reading the body"));

    await expect(saving).rejects.toMatchObject({ code: "stale" });
    expect(http.calls.filter((call) => rpcCall(call).method === "tools/call")).toHaveLength(1);
    expect(service.current.tokens).toBeUndefined();
  });

  it("reports the app's already_exists text from a failed tool call", async () => {
    const text = "the URL https://example.com/a is already bookmarked in /work";
    const { service } = await serviceWith(
      toolCall("marks_create_bookmark", { content: [{ type: "text", text }], isError: true }),
    );

    await expect(
      service.createBookmark({ url: "https://example.com/a", title: "A", folder: "/work" }),
    ).rejects.toMatchObject({ code: "tool", message: text });
    expect(service.current.lastFolder).toBeUndefined();
  });
});
