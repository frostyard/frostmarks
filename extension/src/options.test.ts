// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import type { BrowserApi } from "./browser";
import { CLIENT_REPLACED_MESSAGE } from "./service";

const ORIGIN = "https://lodge.example.com";

function flush(): Promise<void> {
  return new Promise((done) => setTimeout(done, 0));
}

describe("the options click path", () => {
  it("keeps the client-replaced notice after the cached redraw, with one Connect and no access request", async () => {
    document.body.innerHTML = `
      <input id="address" />
      <button id="connect"></button>
      <button id="sign-out"></button>
      <button id="open-approval"></button>
      <button id="ask-again"></button>
      <button id="check-again"></button>
      <p id="status"></p>
      <p id="detail"></p>
      <p id="permission-note"></p>
    `;
    const ops: string[] = [];
    const state = { version: 1, origin: ORIGIN, client: { id: "new-client", redirectUri: "", origin: ORIGIN } };
    const browser = {
      permissions: { request: async () => true },
      runtime: {
        sendMessage: async (message: { op: string }) => {
          ops.push(message.op);
          if (message.op === "connect") {
            return { ok: true, step: "signin", message: CLIENT_REPLACED_MESSAGE, state, permission: true };
          }
          if (message.op === "requestAccess") return { ok: true };
          return { ok: true, state, permission: true, tools: [] };
        },
      },
    };
    (globalThis as { browser?: BrowserApi }).browser = browser as unknown as BrowserApi;
    vi.resetModules();
    await import("./options");
    await flush();

    const address = document.getElementById("address") as HTMLInputElement;
    address.value = ORIGIN;
    (document.getElementById("connect") as HTMLButtonElement).click();
    await flush();
    await flush();

    expect(ops.filter((op) => op === "connect")).toHaveLength(1);
    expect(ops).not.toContain("requestAccess");
    expect(document.getElementById("status")?.textContent).toBe(CLIENT_REPLACED_MESSAGE);
  });
});
