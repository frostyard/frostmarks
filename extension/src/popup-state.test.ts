import { describe, expect, it } from "vitest";
import { type PopupActions, popupView, saveResult, saveWith, startFolder } from "./popup-state";
import { READ_TOOL, WRITE_TOOL } from "./state";

const URL = "https://example.com/article";
const INPUT = { url: URL, title: "An article", folder: "/work" };

// sendWith scripts the background's answers and records each operation.
function sendWith(replies: unknown[]): { actions: PopupActions; ops: string[] } {
  const ops: string[] = [];
  const actions: PopupActions = {
    send: async (op: string) => {
      ops.push(op);
      return replies.shift();
    },
  };
  return { actions, ops };
}

describe("the popup's view", () => {
  it("save is off for a non-http tab", () => {
    for (const url of ["chrome://settings", "about:blank", "moz-extension://fixed/options.html", "", undefined]) {
      const view = popupView({ url, signedIn: true, permission: true, tools: [READ_TOOL, WRITE_TOOL] });
      expect(view.save, String(url)).toBe(false);
      expect(view.kind).toBe("not-http");
    }
    expect(popupView({ url: "http://127.0.0.1:8080/x", signedIn: true, permission: true, tools: [] }).save).toBe(false);
    expect(popupView({ url: URL, signedIn: true, permission: true, tools: [READ_TOOL, WRITE_TOOL] }).kind).toBe(
      "ready",
    );
  });

  it("save is off when only read is approved", () => {
    const view = popupView({ url: URL, signedIn: true, permission: true, tools: [READ_TOOL] });
    expect(view.save).toBe(false);
    expect(view.kind).toBe("missing-write");
    expect(view.message).toContain("marks:write");
    expect(view.optionsLink).toBe(true);
  });

  it("save is off when only write is approved", () => {
    const view = popupView({ url: URL, signedIn: true, permission: true, tools: [WRITE_TOOL] });
    expect(view.save).toBe(false);
    expect(view.kind).toBe("missing-read");
    expect(view.message).toContain("marks:read");
    expect(view.optionsLink).toBe(true);
  });

  it("says a missing sign-in or host permission, and links the options page", () => {
    const signedOut = popupView({ url: URL, signedIn: false, permission: false, tools: [] });
    expect(signedOut).toMatchObject({ save: false, kind: "signin", message: "Sign in again", optionsLink: true });
    const noPermission = popupView({ url: URL, signedIn: true, permission: false, tools: [] });
    expect(noPermission).toMatchObject({
      save: false,
      kind: "permission",
      message: "Needs permission for lodge",
      optionsLink: true,
    });
  });
});

describe("the popup's folder picker", () => {
  it("a missing last folder falls back to /", () => {
    expect(startFolder("/work", ["/", "/reading"])).toBe("/");
    expect(startFolder(undefined, ["/", "/work"])).toBe("/");
    expect(startFolder("/work", ["/", "/work", "/work/deep"])).toBe("/work");
    expect(startFolder("/reading", ["/"])).toBe("/");
  });
});

describe("the popup's save", () => {
  it("already_exists shows the tool's text", async () => {
    const text = "the URL https://example.com/article is already bookmarked in /work";
    const { actions } = sendWith([
      { ok: false, code: "tool", message: text },
      { ok: true, folders: ["/", "/work"] },
    ]);
    const outcome = await saveWith(actions, INPUT);
    expect(outcome.result.text).toBe(text);
  });

  it("a failure after send says Not sure it was saved", async () => {
    const { actions } = sendWith([
      { ok: false, code: "not-sure", message: "connection reset" },
      { ok: true, folders: ["/", "/work"], lastFolder: "/work" },
    ]);
    const outcome = await saveWith(actions, INPUT);
    expect(outcome.result.text).toBe("Not sure it was saved; check frostmarks");
    expect(outcome.result.optionsLink).toBe(false);
  });

  it("an insufficient_scope error reloads the folders", async () => {
    const { actions, ops } = sendWith([
      { ok: false, code: "gateway", message: "insufficient_scope: marks:read is required" },
      { ok: true, folders: ["/", "/work"], lastFolder: "/work" },
    ]);
    const outcome = await saveWith(actions, INPUT);
    expect(outcome.result.text).toContain("insufficient_scope");
    expect(ops).toEqual(["saveBookmark", "folders"]);
    expect(outcome.folders).toEqual({ ok: true, list: { folders: ["/", "/work"], lastFolder: "/work" } });
    expect(outcome.result.reload).toBe(true);
  });

  it("keeps the save error when the folder reload fails", async () => {
    const { actions } = sendWith([
      { ok: false, code: "tool", message: "the URL is already bookmarked in /work" },
      { ok: false, code: "gateway", message: "insufficient_scope: marks:read is required" },
    ]);
    const outcome = await saveWith(actions, INPUT);
    expect(outcome.result.text).toBe("the URL is already bookmarked in /work");
    expect(outcome.folders).toEqual({ ok: false, message: "insufficient_scope: marks:read is required" });
  });

  it("shows the saved folder and asks for no reload", async () => {
    const { actions, ops } = sendWith([{ ok: true, folder: "/work" }]);
    const outcome = await saveWith(actions, INPUT);
    expect(outcome.result).toMatchObject({ text: "Saved to /work", reload: false });
    expect(ops).toEqual(["saveBookmark"]);
  });

  it("keeps the save off after a sign-in or permission failure", () => {
    expect(saveResult({ ok: false, code: "signin-required", message: "x" })).toMatchObject({
      text: "Sign in again",
      reload: false,
      optionsLink: true,
    });
    expect(saveResult({ ok: false, code: "needs-permission", message: "x" })).toMatchObject({
      text: "Needs permission for lodge",
      reload: false,
      optionsLink: true,
    });
    expect(saveResult({ ok: false })).toMatchObject({ text: "Something went wrong", reload: true });
  });
});
