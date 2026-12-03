// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import type { BrowserApi } from "./browser";
import { READ_TOOL, WRITE_TOOL } from "./state";

const URL = "https://example.com/article";

function flush(): Promise<void> {
  return new Promise((done) => setTimeout(done, 0));
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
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

interface Recorded {
  op: string;
  url?: unknown;
  title?: unknown;
  folder?: unknown;
}

// popup runs the real popup page with a scripted background. The folder
// answer can be held open, so a test can see Save before it arrives.
function popup(handler: (message: Recorded) => unknown | Promise<unknown>) {
  const ops: Recorded[] = [];
  const browser = {
    tabs: { query: async () => [{ url: URL, title: "An article" }] },
    runtime: {
      getURL: (path: string) => `moz-extension://fixed/${path}`,
      sendMessage: async (message: Recorded) => {
        ops.push(message);
        return await handler(message);
      },
    },
  };
  (globalThis as { browser?: BrowserApi }).browser = browser as unknown as BrowserApi;
  vi.resetModules();
  const opened = import("./popup");
  return { ops, opened };
}

const readyTools = [READ_TOOL, WRITE_TOOL];

function saveButton(): HTMLButtonElement {
  return document.getElementById("save") as HTMLButtonElement;
}

function folderSelect(): HTMLSelectElement {
  return document.getElementById("folder") as HTMLSelectElement;
}

function folderOptions(): string[] {
  return Array.from(folderSelect().options).map((option) => option.value);
}

describe("the popup's page", () => {
  it("starts on the last folder and shows Saved to the folder", async () => {
    page();
    const { ops, opened } = popup((message) => {
      if (message.op === "popup") {
        return { ok: true, signedIn: true, permission: true, tools: readyTools, lastFolder: "/work" };
      }
      if (message.op === "folders") return { ok: true, folders: ["/", "/work"], lastFolder: "/work" };
      if (message.op === "saveBookmark") return { ok: true, folder: "/work" };
      return { ok: false, message: "unknown operation" };
    });
    await opened;
    await flush();
    await flush();

    expect((document.getElementById("title") as HTMLInputElement).value).toBe("An article");
    expect(document.getElementById("url")?.textContent).toBe(URL);
    expect(folderSelect().value).toBe("/work");
    expect(saveButton().disabled).toBe(false);

    saveButton().click();
    await flush();
    await flush();

    expect(ops.map((op) => op.op)).toEqual(["popup", "folders", "saveBookmark"]);
    expect(ops[2]).toMatchObject({ op: "saveBookmark", url: URL, title: "An article", folder: "/work" });
    expect(document.getElementById("result")?.textContent).toBe("Saved to /work");
  });

  it("keeps Save off until the folders arrive, then sends the chosen folder", async () => {
    page();
    const folders = deferred<unknown>();
    const { ops, opened } = popup((message) => {
      if (message.op === "popup") return { ok: true, signedIn: true, permission: true, tools: readyTools };
      if (message.op === "folders") return folders.promise;
      if (message.op === "saveBookmark") return { ok: true, folder: "/reading" };
      return { ok: false, message: "unknown operation" };
    });
    await opened;
    await flush();
    await flush();

    // The folder answer is still open: no picker, and no save.
    expect(saveButton().disabled).toBe(true);
    expect(folderSelect().disabled).toBe(true);
    saveButton().click();
    await flush();
    expect(ops.some((op) => op.op === "saveBookmark")).toBe(false);

    folders.resolve({ ok: true, folders: ["/", "/work", "/reading"], lastFolder: "/work" });
    await flush();
    await flush();

    expect(saveButton().disabled).toBe(false);
    expect(folderSelect().disabled).toBe(false);
    expect(folderSelect().value).toBe("/work");
    folderSelect().value = "/reading";
    saveButton().click();
    await flush();
    await flush();

    expect(ops.find((op) => op.op === "saveBookmark")).toMatchObject({ url: URL, folder: "/reading" });
    expect(document.getElementById("result")?.textContent).toBe("Saved to /reading");
  });

  it("keeps Save off and shows the list's own error when the folders fail", async () => {
    page();
    popup((message) => {
      if (message.op === "popup") return { ok: true, signedIn: true, permission: true, tools: readyTools };
      if (message.op === "folders") {
        return { ok: false, code: "gateway", message: "insufficient_scope: marks:read is required" };
      }
      return { ok: true, folder: "/" };
    });
    await flush();
    await flush();

    expect(saveButton().disabled).toBe(true);
    expect(folderSelect().disabled).toBe(true);
    expect(folderOptions()).toEqual([]);
    expect(document.getElementById("result")?.textContent).toContain("insufficient_scope");
  });

  it("reloads the folders after a failed save and keeps the remembered folder", async () => {
    page();
    let saves = 0;
    let folderCalls = 0;
    const { ops } = popup((message) => {
      if (message.op === "popup") return { ok: true, signedIn: true, permission: true, tools: readyTools };
      if (message.op === "folders") {
        folderCalls += 1;
        // The reload after the failed save lists a changed tree.
        if (folderCalls > 1) return { ok: true, folders: ["/", "/reading"], lastFolder: "/reading" };
        return { ok: true, folders: ["/", "/work", "/reading"], lastFolder: "/work" };
      }
      if (message.op === "saveBookmark") {
        saves += 1;
        return { ok: false, code: "tool", message: "the URL is already bookmarked in /reading" };
      }
      return { ok: false, message: "unknown" };
    });
    await flush();
    await flush();
    folderSelect().value = "/reading";
    saveButton().click();
    await flush();
    await flush();

    expect(saves).toBe(1);
    expect(ops.filter((op) => op.op === "folders")).toHaveLength(2);
    expect(document.getElementById("result")?.textContent).toBe("the URL is already bookmarked in /reading");
    // The reloaded list still holds the chosen folder, so Save stays on and
    // the picker keeps the selection instead of collapsing to /.
    expect(folderOptions()).toEqual(["/", "/reading"]);
    expect(folderSelect().value).toBe("/reading");
    expect(saveButton().disabled).toBe(false);
  });

  it("keeps the save error and fails closed when the reload fails", async () => {
    page();
    let folderCalls = 0;
    popup((message) => {
      if (message.op === "popup") return { ok: true, signedIn: true, permission: true, tools: readyTools };
      if (message.op === "folders") {
        folderCalls += 1;
        if (folderCalls > 1)
          return { ok: false, code: "gateway", message: "insufficient_scope: marks:read is required" };
        return { ok: true, folders: ["/", "/work"], lastFolder: "/work" };
      }
      if (message.op === "saveBookmark") {
        return { ok: false, code: "tool", message: "the URL is already bookmarked in /work" };
      }
      return { ok: false, message: "unknown" };
    });
    await flush();
    await flush();
    saveButton().click();
    await flush();
    await flush();

    expect(document.getElementById("result")?.textContent).toBe("the URL is already bookmarked in /work");
    expect(saveButton().disabled).toBe(true);
    expect(folderSelect().disabled).toBe(true);
  });
});
