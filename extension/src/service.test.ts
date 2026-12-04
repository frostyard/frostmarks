import { describe, expect, it } from "vitest";
import { hostPattern, lodgeOrigin } from "./address";
import { ServiceError } from "./errors";
import { ExtensionService } from "./service";
import { type ExtensionState, STORAGE_KEY, setupStep } from "./state";
import { FakeBrowser, fakeFetch, jsonResponse } from "./test-support";

const ORIGIN = "https://lodge.example.com:8443";
const REDIRECT = "https://abcdefghijklmnop.chromiumapp.org/";
const CLIENT = { id: "client-1", redirectUri: REDIRECT, origin: ORIGIN };
function seeded(patch: Partial<ExtensionState> = {}): ExtensionState {
  return { version: 1, ...patch };
}
function serviceWith(browser: FakeBrowser, fetchCalls: Parameters<typeof fakeFetch>[0], now = () => 1_000_000) {
  const http = fakeFetch(fetchCalls);
  const service = new ExtensionService({
    api: browser,
    fetch: http.fetch,
    now,
    clientName: "frostmarks extension (Chromium)",
  });
  return { service, http };
}
describe("setup state", () => {
  it("resumes at the first step not done", () => {
    expect(setupStep(seeded())).toBe("address");
    expect(setupStep(seeded({ origin: ORIGIN }))).toBe("register");
    expect(setupStep(seeded({ origin: ORIGIN, client: CLIENT }))).toBe("signin");
    expect(
      setupStep(
        seeded({
          origin: ORIGIN,
          client: CLIENT,
          tokens: { access: "a", refresh: "r", expiresAt: 2_000_000 },
        }),
      ),
    ).toBe("access");
    expect(
      setupStep(
        seeded({
          origin: ORIGIN,
          client: CLIENT,
          tokens: { access: "a", refresh: "r", expiresAt: 2_000_000 },
          request: { url: `${ORIGIN}/approve`, request: "req-1", expires: 2_000_000 },
        }),
      ),
    ).toBe("tools");
  });
});
describe("lodge's address", () => {
  it("refuses http except on 127.0.0.1 and localhost", () => {
    expect(lodgeOrigin("https://lodge.example.com")).toBe("https://lodge.example.com");
    expect(lodgeOrigin("http://127.0.0.1:8080")).toBe("http://127.0.0.1:8080");
    expect(lodgeOrigin("http://localhost:8080")).toBe("http://localhost:8080");
    expect(() => lodgeOrigin("http://lodge.example.com")).toThrow(/https/);
    expect(() => lodgeOrigin("http://192.0.2.2:8080")).toThrow(/https/);
    expect(() => lodgeOrigin("https://lodge.example.com/oauth")).toThrow(/origin/);
    expect(() => lodgeOrigin("ftp://lodge.example.com")).toThrow(/https/);
  });
  it("reuses a client only for the same origin and redirect URI", async () => {
    const browser = new FakeBrowser();
    const { service, http } = serviceWith(browser, () => jsonResponse(201, { client_id: "fresh" }));
    await service.load();
    await service.setAddress(ORIGIN);
    const first = await service.ensureClient();
    expect(first.id).toBe("fresh");
    // Same origin and redirect URI: no second registration.
    expect((await service.ensureClient()).id).toBe("fresh");
    expect(http.calls.filter((call) => call.url.endsWith("/oauth/register"))).toHaveLength(1);
    // A changed redirect URI registers again.
    browser.redirectUri = "https://zyxwvutsrqponml.chromiumapp.org/";
    const second = await service.ensureClient();
    expect(second.id).toBe("fresh");
    expect(second.redirectUri).toBe(browser.redirectUri);
    expect(http.calls.filter((call) => call.url.endsWith("/oauth/register"))).toHaveLength(2);
  });
  it("clears the client on invalid_client and registers again", async () => {
    const browser = new FakeBrowser();
    let tokenCalls = 0;
    const { service, http } = serviceWith(browser, (call) => {
      if (call.url.endsWith("/oauth/register")) return jsonResponse(201, { client_id: "new-client" });
      if (call.url.endsWith("/oauth/token")) {
        tokenCalls += 1;
        if (tokenCalls === 1) return jsonResponse(400, { error: "invalid_client" });
        return jsonResponse(200, { access_token: "access-2", refresh_token: "refresh-2", expires_in: 3600 });
      }
      return jsonResponse(404, {});
    });
    await service.load();
    await service.setAddress(ORIGIN);
    // A client that lodge no longer knows.
    service.current.client = { id: "stale", redirectUri: REDIRECT, origin: ORIGIN };
    const result = await service.connect();
    expect(result.step).toBe("access");
    expect(service.current.client?.id).toBe("new-client");
    expect(service.current.tokens?.access).toBe("access-2");
    expect(tokenCalls).toBe(2);
    expect(http.calls.filter((call) => call.url.endsWith("/oauth/register"))).toHaveLength(1);
  });
  it("refuses the code on a state mismatch and sends no token request", async () => {
    const browser = new FakeBrowser();
    browser.authFlow = async () => `${REDIRECT}?code=test-code&state=wrong`;
    const { service, http } = serviceWith(browser, () => jsonResponse(201, { client_id: "client" }));
    await service.load();
    await service.setAddress(ORIGIN);
    await expect(service.connect()).rejects.toMatchObject({ code: "state-mismatch" });
    expect(http.calls.some((call) => call.url.endsWith("/oauth/token"))).toBe(false);
  });
});
describe("tokens", () => {
  it("refreshes once for concurrent calls", async () => {
    const browser = new FakeBrowser();
    let tokenCalls = 0;
    const { service } = serviceWith(browser, (call) => {
      if (call.url.endsWith("/oauth/token")) {
        tokenCalls += 1;
        return jsonResponse(200, { access_token: "new-access", refresh_token: "new-refresh", expires_in: 3600 });
      }
      return jsonResponse(404, {});
    });
    await service.load();
    service.current.origin = ORIGIN;
    service.current.client = CLIENT;
    service.current.tokens = { access: "old", refresh: "old-refresh", expiresAt: 1_000_000 };
    const [first, second] = await Promise.all([service.accessToken(), service.accessToken()]);
    expect(first).toBe("new-access");
    expect(second).toBe("new-access");
    expect(tokenCalls).toBe(1);
  });
  it("writes the rotated pair in one storage write", async () => {
    const browser = new FakeBrowser();
    const { service } = serviceWith(browser, () =>
      jsonResponse(200, { access_token: "new-access", refresh_token: "new-refresh", expires_in: 3600 }),
    );
    await service.load();
    service.current.origin = ORIGIN;
    service.current.client = CLIENT;
    service.current.tokens = { access: "old", refresh: "old-refresh", expiresAt: 1_000_000 };
    await service.setAddress(ORIGIN); // keep a baseline write
    const before = browser.storage["local"].writes.length;
    await service.refresh();
    expect(browser.storage["local"].writes.length - before).toBe(1);
    const written = browser.storage["local"].writes.at(-1)?.[STORAGE_KEY] as ExtensionState;
    expect(written.tokens?.access).toBe("new-access");
    expect(written.tokens?.refresh).toBe("new-refresh");
  });
});
describe("sign out", () => {
  it("clears the local state when revoke fails", async () => {
    const browser = new FakeBrowser();
    const { service } = serviceWith(browser, () => {
      throw new Error("network down");
    });
    await service.load();
    service.current.origin = ORIGIN;
    service.current.client = CLIENT;
    service.current.tokens = { access: "a", refresh: "r", expiresAt: 2_000_000 };
    service.current.request = { url: `${ORIGIN}/approve`, request: "req", expires: 2_000_000 };
    service.current.tools = ["marks_list_folders"];
    const result = await service.signOut();
    expect(result.revokeFailed).toBe(true);
    expect(service.current.tokens).toBeUndefined();
    expect(service.current.request).toBeUndefined();
    expect(service.current.tools).toBeUndefined();
    expect(service.current.client?.id).toBe("client-1");
    expect(service.current.origin).toBe(ORIGIN);
  });
});
describe("address changes", () => {
  it("a new port on the same host keeps the permission", async () => {
    const browser = new FakeBrowser();
    const { service } = serviceWith(browser, () => jsonResponse(200, {}));
    await service.load();
    await service.setAddress("https://lodge.example.com:8443");
    service.current.tokens = { access: "a", refresh: "r", expiresAt: 2_000_000 };
    const result = await service.setAddress("https://lodge.example.com:9443");
    expect(result.permissionRemoved).toBe(false);
    expect(browser.permissionRemovals).toHaveLength(0);
    expect(await service.hasPermission()).toBe(true);
    expect(service.current.origin).toBe("https://lodge.example.com:9443");
    expect(service.current.tokens).toBeUndefined();
    expect(service.current.client).toBeUndefined();
  });
});
describe("setup connection", () => {
  it("reports the first step after a successful sign-in", async () => {
    const browser = new FakeBrowser();
    const { service } = serviceWith(browser, (call) => {
      if (call.url.endsWith("/oauth/register")) return jsonResponse(201, { client_id: "client-1" });
      if (call.url.endsWith("/oauth/token")) {
        return jsonResponse(200, { access_token: "a", refresh_token: "r", expires_in: 3600 });
      }
      return jsonResponse(404, {});
    });
    await service.load();
    await service.setAddress(ORIGIN);
    await expect(service.connect()).resolves.toEqual({ step: "access" });
  });
  it("refuses to connect without the host permission", async () => {
    const browser = new FakeBrowser();
    browser.granted = false;
    const { service } = serviceWith(browser, () => jsonResponse(500, {}));
    await service.load();
    await service.setAddress(ORIGIN);
    await expect(service.connect()).rejects.toBeInstanceOf(ServiceError);
    await expect(service.connect()).rejects.toMatchObject({ code: "needs-permission" });
  });
});
describe("connection changes while an operation is in flight", () => {
  function deferredBrowser(): { browser: FakeBrowser; started: Promise<void>; finish: () => void } {
    const browser = new FakeBrowser();
    let markStarted: () => void = () => undefined;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    let finish: () => void = () => undefined;
    browser.authFlow = (url) =>
      new Promise((resolve) => {
        finish = () => resolve(`${REDIRECT}?code=test-code&state=${new URL(url).searchParams.get("state") ?? ""}`);
        markStarted();
      });
    return { browser, started, finish: () => finish() };
  }
  it("discards a sign-in that finishes after Sign out", async () => {
    const { browser, started, finish } = deferredBrowser();
    const { service } = serviceWith(browser, (call) => {
      if (call.url.endsWith("/oauth/register")) return jsonResponse(201, { client_id: "client-1" });
      if (call.url.endsWith("/oauth/token")) {
        return jsonResponse(200, { access_token: "a", refresh_token: "r", expires_in: 3600 });
      }
      return jsonResponse(404, {});
    });
    await service.load();
    await service.setAddress(ORIGIN);
    const connecting = service.connect();
    await started;
    const out = await service.signOut();
    expect(out.revokeFailed).toBe(false);
    finish();
    await expect(connecting).rejects.toMatchObject({ code: "stale" });
    expect(service.current.tokens).toBeUndefined();
    expect(service.current.origin).toBe(ORIGIN);
  });
  it("discards a sign-in that finishes after the address changed", async () => {
    const { browser, started, finish } = deferredBrowser();
    const { service } = serviceWith(browser, (call) => {
      if (call.url.endsWith("/oauth/register")) return jsonResponse(201, { client_id: "client-1" });
      if (call.url.endsWith("/oauth/token")) {
        return jsonResponse(200, { access_token: "a", refresh_token: "r", expires_in: 3600 });
      }
      return jsonResponse(404, {});
    });
    await service.load();
    await service.setAddress(ORIGIN);
    const connecting = service.connect();
    await started;
    await service.setAddress("https://other.example.com");
    finish();
    await expect(connecting).rejects.toMatchObject({ code: "stale" });
    expect(service.current.origin).toBe("https://other.example.com");
    expect(service.current.tokens).toBeUndefined();
    expect(service.current.client).toBeUndefined();
  });
  it("discards a refresh that finishes after Sign out", async () => {
    const browser = new FakeBrowser();
    let finish: () => void = () => undefined;
    let markStarted: () => void = () => undefined;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    const { service } = serviceWith(browser, (call) => {
      if (call.url.endsWith("/oauth/token")) {
        return new Promise((resolve) => {
          finish = () => resolve(jsonResponse(200, { access_token: "new", refresh_token: "new-r", expires_in: 3600 }));
          markStarted();
        });
      }
      return jsonResponse(404, {});
    });
    await service.load();
    service.current.origin = ORIGIN;
    service.current.client = CLIENT;
    service.current.tokens = { access: "old", refresh: "old-r", expiresAt: 1_000_000 };
    const refreshing = service.accessToken();
    await started;
    await service.signOut();
    finish();
    await expect(refreshing).rejects.toMatchObject({ code: "stale" });
    expect(service.current.tokens).toBeUndefined();
  });
});

describe("overlapping address changes", () => {
  it("serializes two changes across a deferred revoke", async () => {
    const browser = new FakeBrowser();
    let finishRevoke: () => void = () => undefined;
    let markRevoke: () => void = () => undefined;
    const revokeStarted = new Promise<void>((resolve) => {
      markRevoke = resolve;
    });
    const { service, http } = serviceWith(browser, (call) => {
      if (call.url.endsWith("/oauth/revoke")) {
        return new Promise((resolve) => {
          finishRevoke = () => resolve(jsonResponse(200, {}));
          markRevoke();
        });
      }
      if (call.url.endsWith("/oauth/register")) return jsonResponse(201, { client_id: "client-c" });
      return jsonResponse(404, {});
    });
    await service.load();
    await service.setAddress(ORIGIN);
    service.current.tokens = { access: "a", refresh: "r", expiresAt: 2_000_000 };
    service.current.client = { id: "old", redirectUri: REDIRECT, origin: ORIGIN };

    const first = service.setAddress("https://b.example.com");
    await revokeStarted;
    const second = service.setAddress("https://c.example.com");
    finishRevoke();
    await first;
    await second;

    expect(service.current.origin).toBe("https://c.example.com");
    expect(service.current.tokens).toBeUndefined();
    expect(service.current.client).toBeUndefined();

    const client = await service.ensureClient();
    expect(client.origin).toBe("https://c.example.com");
    expect(http.calls.some((call) => call.url === "https://c.example.com/oauth/register")).toBe(true);
    expect(http.calls.some((call) => call.url.startsWith("https://b.example.com/oauth"))).toBe(false);
  });
});

describe("the unbound registration window", () => {
  const DAY = 24 * 60 * 60 * 1000;

  it("retires a known never-bound client after 24 hours and registers again", async () => {
    const browser = new FakeBrowser();
    const now = 10 * DAY;
    const { service, http } = serviceWith(
      browser,
      (call) => {
        if (call.url.endsWith("/oauth/register")) return jsonResponse(201, { client_id: "fresh" });
        return jsonResponse(404, {});
      },
      () => now,
    );
    await service.load();
    await service.setAddress(ORIGIN);
    service.current.client = {
      id: "old",
      redirectUri: REDIRECT,
      origin: ORIGIN,
      registeredAt: now - DAY - 1,
      everBound: false,
    };

    const client = await service.ensureClient();

    expect(client.id).toBe("fresh");
    expect(client.registeredAt).toBe(now);
    expect(client.everBound).toBe(false);
    expect(http.calls.filter((call) => call.url.endsWith("/oauth/register"))).toHaveLength(1);
  });

  it("reuses a fresh unbound client and an established old client", async () => {
    const browser = new FakeBrowser();
    const now = 10 * DAY;
    const { service, http } = serviceWith(
      browser,
      (call) => {
        if (call.url.endsWith("/oauth/register")) return jsonResponse(201, { client_id: "new" });
        return jsonResponse(404, {});
      },
      () => now,
    );
    await service.load();
    await service.setAddress(ORIGIN);

    service.current.client = {
      id: "fresh",
      redirectUri: REDIRECT,
      origin: ORIGIN,
      registeredAt: now - DAY + 1000,
      everBound: false,
    };
    expect((await service.ensureClient()).id).toBe("fresh");

    service.current.client = {
      id: "bound",
      redirectUri: REDIRECT,
      origin: ORIGIN,
      registeredAt: now - 5 * DAY,
      everBound: true,
    };
    expect((await service.ensureClient()).id).toBe("bound");
    expect(http.calls.filter((call) => call.url.endsWith("/oauth/register"))).toHaveLength(0);
  });

  it("keeps the client and resumes after a cancelled sign-in", async () => {
    const browser = new FakeBrowser();
    browser.authFlow = async () => {
      throw new Error("closed");
    };
    const { service } = serviceWith(browser, (call) => {
      if (call.url.endsWith("/oauth/register")) return jsonResponse(201, { client_id: "client-1" });
      return jsonResponse(404, {});
    });
    await service.load();
    await service.setAddress(ORIGIN);

    await expect(service.connect()).rejects.toMatchObject({ code: "signin-cancelled" });

    expect(service.current.client?.id).toBe("client-1");
    expect(service.current.tokens).toBeUndefined();
    expect(service.current.origin).toBe(ORIGIN);
  });
});

describe("the OAuth permission gate", () => {
  it("keeps the stored tokens when a refresh has no permission", async () => {
    const browser = new FakeBrowser();
    const { service, http } = serviceWith(browser, () => jsonResponse(200, {}));
    await service.load();
    service.current.origin = ORIGIN;
    service.current.client = CLIENT;
    service.current.tokens = { access: "a", refresh: "r", expiresAt: 1_000_000 };
    browser.granted = false;

    await expect(service.refresh()).rejects.toMatchObject({ code: "needs-permission" });

    expect(service.current.tokens?.refresh).toBe("r");
    expect(http.calls).toHaveLength(0);
  });

  it("gates registration and rechecks after the permission returns", async () => {
    const browser = new FakeBrowser();
    browser.granted = false;
    const { service, http } = serviceWith(browser, (call) => {
      if (call.url.endsWith("/oauth/register")) return jsonResponse(201, { client_id: "client-1" });
      return jsonResponse(404, {});
    });
    await service.load();
    await service.setAddress(ORIGIN);

    await expect(service.ensureClient()).rejects.toMatchObject({ code: "needs-permission" });
    expect(http.calls).toHaveLength(0);

    browser.granted = true;
    const client = await service.ensureClient();
    expect(client.id).toBe("client-1");
    expect(http.calls.filter((call) => call.url.endsWith("/oauth/register"))).toHaveLength(1);
  });
});

describe("a direct Sign out during an address change", () => {
  it("clears rotated credentials before the new origin is used and queues Sign out", async () => {
    const browser = new FakeBrowser();
    const revokes: Array<() => void> = [];
    let markRevoke: () => void = () => undefined;
    const revokeStarted = new Promise<void>((resolve) => {
      markRevoke = resolve;
    });
    const { service, http } = serviceWith(browser, (call) => {
      if (call.url.endsWith("/oauth/revoke")) {
        return new Promise((resolve) => {
          revokes.push(() => resolve(jsonResponse(200, {})));
          markRevoke();
        });
      }
      if (call.url.endsWith("/oauth/token")) {
        return jsonResponse(200, { access_token: "rotated", refresh_token: "rotated-r", expires_in: 3600 });
      }
      if (call.url.endsWith("/oauth/register")) return jsonResponse(201, { client_id: "client-b" });
      return jsonResponse(404, {});
    });
    await service.load();
    await service.setAddress(ORIGIN);
    service.current.tokens = { access: "a", refresh: "r", expiresAt: 2_000_000 };
    service.current.client = { id: "old", redirectUri: REDIRECT, origin: ORIGIN };
    const moving = service.setAddress("https://b.example.com");
    await revokeStarted;
    const refreshed = await service.refresh();
    expect(refreshed.refresh).toBe("rotated-r");
    const signingOut = service.signOut();
    expect(revokes).toHaveLength(1);
    revokes[0]?.();
    await moving;
    expect(service.current.origin).toBe("https://b.example.com");
    expect(service.current.tokens).toBeUndefined();
    expect(service.current.client).toBeUndefined();
    await signingOut;
    expect(revokes).toHaveLength(1);
    expect(http.calls.some((call) => call.url === `${ORIGIN}/oauth/revoke`)).toBe(true);
    const client = await service.ensureClient();
    expect(client.origin).toBe("https://b.example.com");
    expect(http.calls.some((call) => call.url === "https://b.example.com/oauth/register")).toBe(true);
  });
});

describe("the browser checks' build", () => {
  function e2eService(e2e: boolean) {
    const browser = new FakeBrowser();
    let clock = 1_000_000;
    const http = fakeFetch((call) => {
      if (call.url.endsWith("/oauth/register")) return jsonResponse(201, { client_id: "client-1" });
      return jsonResponse(200, { access_token: "a", refresh_token: "r", expires_in: 3600 });
    });
    const service = new ExtensionService({ api: browser, fetch: http.fetch, now: () => clock, e2e });
    return { service, http, advance: (ms: number) => (clock += ms) };
  }
  it("the E2E build sees a 60-second token and refreshes it only inside 10 seconds", async () => {
    const { service, http, advance } = e2eService(true);
    await service.load();
    await service.setAddress(ORIGIN);
    await service.connect();
    expect(service.current.tokens?.expiresAt).toBe(1_060_000);
    advance(49_000);
    expect(await service.accessToken()).toBe("a");
    expect(http.calls.filter((call) => call.url.endsWith("/oauth/token"))).toHaveLength(1);
    advance(2_000);
    expect(await service.accessToken()).toBe("a");
    expect(http.calls.filter((call) => call.url.endsWith("/oauth/token"))).toHaveLength(2);
  });
  it("an ordinary build keeps lodge's expiry and 60-second threshold", async () => {
    const { service, http, advance } = e2eService(false);
    await service.load();
    await service.setAddress(ORIGIN);
    await service.connect();
    expect(service.current.tokens?.expiresAt).toBe(4_600_000);
    advance(3_539_000);
    await service.accessToken();
    expect(http.calls.filter((call) => call.url.endsWith("/oauth/token"))).toHaveLength(1);
  });
});
