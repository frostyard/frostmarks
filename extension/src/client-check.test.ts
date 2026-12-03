import { describe, expect, it } from "vitest";
import { CLIENT_REPLACED_MESSAGE, ExtensionService } from "./service";
import { setupStep } from "./state";
import { FakeBrowser, fakeFetch, jsonResponse, type RecordedCall, textResponse } from "./test-support";

const ORIGIN = "https://lodge.example.com:8443";
const REDIRECT = "https://abcdefghijklmnop.chromiumapp.org/";
const CLIENT = { id: "old-client", redirectUri: REDIRECT, origin: ORIGIN };

function bodyOf(call: RecordedCall): string {
  return typeof call.init?.body === "string" ? call.init.body : "";
}

async function serviceWith(
  handler: (call: RecordedCall) => ReturnType<typeof jsonResponse> | Promise<ReturnType<typeof jsonResponse>>,
) {
  const browser = new FakeBrowser();
  const http = fakeFetch(handler);
  const service = new ExtensionService({ api: browser, fetch: http.fetch, now: () => 1_000_000 });
  await service.load();
  service.current.origin = ORIGIN;
  service.current.client = { ...CLIENT, registeredAt: 1, everBound: true };
  return { browser, service, http };
}

function closed(browser: FakeBrowser): { launches: () => number } {
  let launches = 0;
  browser.authFlow = async () => {
    launches += 1;
    return undefined;
  };
  return { launches: () => launches };
}

describe("the client check after a closed sign-in", () => {
  it("a closed sign-in with an unknown client registers again once", async () => {
    let registers = 0;
    let checks = 0;
    const { browser, service } = await serviceWith((call) => {
      if (call.url.endsWith("/oauth/register")) {
        registers += 1;
        return jsonResponse(201, { client_id: "new-client" });
      }
      if (bodyOf(call).includes("frostmarks-client-check")) {
        checks += 1;
        return jsonResponse(401, { error: "invalid_client" });
      }
      return jsonResponse(404, {});
    });
    const flow = closed(browser);

    const result = await service.connect();

    expect(result.message).toBe(CLIENT_REPLACED_MESSAGE);
    expect(service.current.client?.id).toBe("new-client");
    expect(registers).toBe(1);
    expect(checks).toBe(1);
    expect(flow.launches()).toBe(1);
    expect(service.current.tokens).toBeUndefined();
  });

  it("a closed sign-in with a known client keeps the client", async () => {
    let checks = 0;
    const { browser, service } = await serviceWith((call) => {
      if (bodyOf(call).includes("frostmarks-client-check")) {
        checks += 1;
        return jsonResponse(400, { error: "invalid_grant" });
      }
      return jsonResponse(500, {});
    });
    closed(browser);

    await expect(service.connect()).rejects.toMatchObject({ code: "signin-cancelled" });
    expect(service.current.client?.id).toBe("old-client");
    expect(checks).toBe(1);
  });

  it("a failed client check keeps the client", async () => {
    const { browser, service } = await serviceWith((call) => {
      if (bodyOf(call).includes("frostmarks-client-check")) return jsonResponse(500, { error: "boom" });
      return jsonResponse(500, {});
    });
    closed(browser);

    await expect(service.connect()).rejects.toMatchObject({ code: "signin-cancelled" });
    expect(service.current.client?.id).toBe("old-client");
  });

  it("a 401 JSON invalid_grant keeps the client and the original failure", async () => {
    let registers = 0;
    const { browser, service } = await serviceWith((call) => {
      if (call.url.endsWith("/oauth/register")) {
        registers += 1;
        return jsonResponse(201, { client_id: "replacement" });
      }
      if (bodyOf(call).includes("frostmarks-client-check")) return jsonResponse(401, { error: "invalid_grant" });
      return jsonResponse(404, {});
    });
    closed(browser);

    await expect(service.connect()).rejects.toMatchObject({ code: "signin-cancelled" });
    expect(service.current.client?.id).toBe("old-client");
    expect(registers).toBe(0);
  });

  it("a 401 non-JSON keeps the client and the original failure", async () => {
    let registers = 0;
    const { browser, service } = await serviceWith((call) => {
      if (call.url.endsWith("/oauth/register")) {
        registers += 1;
        return jsonResponse(201, { client_id: "replacement" });
      }
      if (bodyOf(call).includes("frostmarks-client-check")) return textResponse(401, "not json");
      return jsonResponse(404, {});
    });
    closed(browser);

    await expect(service.connect()).rejects.toMatchObject({ code: "signin-cancelled" });
    expect(service.current.client?.id).toBe("old-client");
    expect(registers).toBe(0);
  });

  it("a 400 JSON invalid_client keeps the client and the original failure", async () => {
    let registers = 0;
    const { browser, service } = await serviceWith((call) => {
      if (call.url.endsWith("/oauth/register")) {
        registers += 1;
        return jsonResponse(201, { client_id: "replacement" });
      }
      if (bodyOf(call).includes("frostmarks-client-check")) return jsonResponse(400, { error: "invalid_client" });
      return jsonResponse(404, {});
    });
    closed(browser);

    await expect(service.connect()).rejects.toMatchObject({ code: "signin-cancelled" });
    expect(service.current.client?.id).toBe("old-client");
    expect(registers).toBe(0);
  });

  it("a no-code redirect runs the check with the failed client's id", async () => {
    let checks = 0;
    let postedClient = "";
    const { browser, service } = await serviceWith((call) => {
      if (bodyOf(call).includes("frostmarks-client-check")) {
        checks += 1;
        postedClient = new URLSearchParams(bodyOf(call)).get("client_id") ?? "";
        return jsonResponse(400, { error: "invalid_grant" });
      }
      return jsonResponse(404, {});
    });
    browser.authFlow = async (url: string) => `${REDIRECT}?state=${new URL(url).searchParams.get("state") ?? ""}`;

    await expect(service.connect()).rejects.toMatchObject({ code: "signin-cancelled" });
    expect(checks).toBe(1);
    expect(postedClient).toBe("old-client");
  });

  it("the client check sends no token of the user's", async () => {
    const { browser, service, http } = await serviceWith((call) => {
      if (bodyOf(call).includes("frostmarks-client-check")) return jsonResponse(400, { error: "invalid_grant" });
      return jsonResponse(500, {});
    });
    closed(browser);
    service.current.tokens = { access: "a", refresh: "user-refresh", expiresAt: 2_000_000 };

    await expect(service.signIn({ ...CLIENT, registeredAt: 1, everBound: true }, ORIGIN, 0)).rejects.toMatchObject({
      code: "signin-cancelled",
    });
    const check = http.calls.find((call) => bodyOf(call).includes("frostmarks-client-check"));
    const body = new URLSearchParams(bodyOf(check as RecordedCall));
    expect(body.get("refresh_token")).toBe("frostmarks-client-check");
    expect(bodyOf(check as RecordedCall)).not.toContain("user-refresh");
  });

  it("a state mismatch or a failed code swap makes no client check", async () => {
    let checks = 0;
    const mismatch = await serviceWith((call) => {
      if (bodyOf(call).includes("frostmarks-client-check")) checks += 1;
      return jsonResponse(500, {});
    });
    mismatch.browser.authFlow = async () => `${REDIRECT}?code=test-code&state=wrong`;
    await expect(mismatch.service.connect()).rejects.toMatchObject({ code: "state-mismatch" });
    expect(checks).toBe(0);

    const swap = await serviceWith((call) => {
      const body = bodyOf(call);
      if (body.includes("frostmarks-client-check")) checks += 1;
      if (body.includes("grant_type=authorization_code")) return jsonResponse(400, { error: "invalid_grant" });
      return jsonResponse(500, {});
    });
    let state = "";
    swap.browser.authFlow = async (url: string) => {
      state = new URL(url).searchParams.get("state") ?? "";
      return `${REDIRECT}?code=test-code&state=${state}`;
    };
    await expect(swap.service.connect()).rejects.toMatchObject({ code: "token-failed" });
    expect(checks).toBe(0);
  });

  it("a client check result after the address or client changed is discarded", async () => {
    let registers = 0;
    let finish: () => void = () => undefined;
    let markStarted: () => void = () => undefined;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    const { browser, service } = await serviceWith((call) => {
      if (call.url.endsWith("/oauth/register")) {
        registers += 1;
        return jsonResponse(201, { client_id: "new-client" });
      }
      if (bodyOf(call).includes("frostmarks-client-check")) {
        return new Promise((resolve) => {
          finish = () => resolve(jsonResponse(401, { error: "invalid_client" }));
          markStarted();
        });
      }
      return jsonResponse(404, {});
    });
    closed(browser);

    const connecting = service.connect();
    await started;
    const moving = service.setAddress("https://other.example.com");
    finish();

    await expect(connecting).rejects.toMatchObject({ code: "signin-cancelled" });
    await moving;
    expect(service.current.origin).toBe("https://other.example.com");
    expect(service.current.client).toBeUndefined();
    expect(registers).toBe(0);

    let registers2 = 0;
    let finish2: () => void = () => undefined;
    let markStarted2: () => void = () => undefined;
    const started2 = new Promise<void>((resolve) => {
      markStarted2 = resolve;
    });
    const second = await serviceWith((call) => {
      if (call.url.endsWith("/oauth/register")) {
        registers2 += 1;
        return jsonResponse(201, { client_id: "replacement" });
      }
      if (bodyOf(call).includes("frostmarks-client-check")) {
        return new Promise((resolve) => {
          finish2 = () => resolve(jsonResponse(401, { error: "invalid_client" }));
          markStarted2();
        });
      }
      return jsonResponse(404, {});
    });
    closed(second.browser);
    const connecting2 = second.service.connect();
    await started2;
    second.service.current.client = { ...CLIENT, id: "other-client", registeredAt: 1, everBound: true };
    finish2();

    await expect(connecting2).rejects.toMatchObject({ code: "signin-cancelled" });
    expect(second.service.current.client?.id).toBe("other-client");
    expect(registers2).toBe(0);
  });

  it("registering again opens no second sign-in window", async () => {
    const { browser, service } = await serviceWith((call) => {
      if (call.url.endsWith("/oauth/register")) return jsonResponse(201, { client_id: "new-client" });
      if (bodyOf(call).includes("frostmarks-client-check")) return jsonResponse(401, { error: "invalid_client" });
      return jsonResponse(404, {});
    });
    const flow = closed(browser);

    await service.connect();

    expect(flow.launches()).toBe(1);
  });

  it("a failed new registration leaves setup at Register", async () => {
    let registers = 0;
    const { browser, service } = await serviceWith((call) => {
      if (call.url.endsWith("/oauth/register")) {
        registers += 1;
        return jsonResponse(500, { error: "boom" });
      }
      if (bodyOf(call).includes("frostmarks-client-check")) return jsonResponse(401, { error: "invalid_client" });
      return jsonResponse(404, {});
    });
    closed(browser);

    await expect(service.connect()).rejects.toMatchObject({ code: "register-failed" });
    expect(registers).toBe(1);
    expect(service.current.client).toBeUndefined();
    expect(setupStep(service.current)).toBe("register");
  });

  it("a revoked item does not reset the client", async () => {
    let registers = 0;
    const { browser, service } = await serviceWith((call) => {
      if (call.url.endsWith("/oauth/register")) registers += 1;
      if (bodyOf(call).includes("frostmarks-client-check")) return jsonResponse(400, { error: "invalid_grant" });
      return jsonResponse(500, {});
    });
    closed(browser);

    await expect(service.connect()).rejects.toMatchObject({ code: "signin-cancelled" });
    expect(registers).toBe(0);
    expect(service.current.client?.id).toBe("old-client");
  });
});
