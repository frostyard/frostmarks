// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import type { BrowserApi } from "./browser";
import { READ_TOOL, WRITE_TOOL } from "./state";

const URL = "https://example.com/article";

function flush(): Promise<void> {
  return new Promise((done) => setTimeout(done, 0));
}

function page(): void {
  document.body.innerHTML = `
    <input id="title" />
    <p id="url"></p>
    <select id="folder"></select>
    <button id="save" disabled></button>
    <p id="note"></p>
    <p id="result"></p>
  `;
}

describe("the popup's page", () => {
  it("starts on the last folder and shows Saved to the folder", async () => {
    page();
    const ops: string[] = [];
    const browser = {
      tabs: {
        query: async () => [{ url: URL, title: "An article" }],
      },
      runtime: {
        getURL: (path: string) => `moz-extension://fixed/${path}`,
        sendMessage: async (message: { op: string }) => {
          ops.push(message.op);
          if (message.op === "popup") {
            return { ok: true, signedIn: true, permission: true, tools: [READ_TOOL, WRITE_TOOL], lastFolder: "/work" };
          }
          if (message.op === "folders") return { ok: true, folders: ["/", "/work"], lastFolder: "/work" };
          if (message.op === "saveBookmark") return { ok: true, folder: "/work" };
          return { ok: false, message: "unknown operation" };
        },
      },
    };
    (globalThis as { browser?: BrowserApi }).browser = browser as unknown as BrowserApi;
    vi.resetModules();
    await import("./popup");
    await flush();
    await flush();

    expect((document.getElementById("title") as HTMLInputElement).value).toBe("An article");
    expect(document.getElementById("url")?.textContent).toBe(URL);
    const folder = document.getElementById("folder") as HTMLSelectElement;
    expect(folder.value).toBe("/work");
    const save = document.getElementById("save") as HTMLButtonElement;
    expect(save.disabled).toBe(false);

    save.click();
    await flush();
    await flush();

    expect(ops).toEqual(["popup", "folders", "saveBookmark"]);
    expect(document.getElementById("result")?.textContent).toBe("Saved to /work");
  });

  it("keeps Save off and names the missing approval", async () => {
    page();
    const browser = {
      tabs: { query: async () => [{ url: URL, title: "An article" }] },
      runtime: {
        getURL: (path: string) => `moz-extension://fixed/${path}`,
        sendMessage: async (message: { op: string }) => {
          if (message.op === "popup") {
            return { ok: true, signedIn: true, permission: true, tools: [READ_TOOL] };
          }
          return { ok: true, folders: ["/"] };
        },
      },
    };
    (globalThis as { browser?: BrowserApi }).browser = browser as unknown as BrowserApi;
    vi.resetModules();
    await import("./popup");
    await flush();
    await flush();

    const save = document.getElementById("save") as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    expect(document.getElementById("note")?.textContent).toContain("marks:write");
  });
});
