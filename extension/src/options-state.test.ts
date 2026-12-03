import { describe, expect, it } from "vitest";
import { optionsAfterOpenFailure, optionsView } from "./options-state";
import { type ExtensionState, READ_TOOL, WRITE_TOOL } from "./state";

const NOW = 1_000_000;
const ORIGIN = "https://lodge.example.com";
const TOKENS = { access: "a", refresh: "r", expiresAt: NOW + 3_600_000 };

function state(patch: Partial<ExtensionState> = {}): ExtensionState {
  return { version: 1, origin: ORIGIN, tokens: TOKENS, ...patch };
}

describe("options states", () => {
  it("needs the host permission before it shows any other state", () => {
    const view = optionsView({ state: state(), now: NOW, permission: false });
    expect(view.kind).toBe("permission");
    expect(view.title).toBe("Needs permission for lodge");
    expect(view.actions.connect).toBe(true);
  });

  it("tools/list decides Ready, Waiting, Read only and Write only", () => {
    const request = { url: `${ORIGIN}/oauth/consent/1`, request: "1", expires: NOW + 1000 };
    const ready = optionsView({ state: state({ tools: [WRITE_TOOL, READ_TOOL] }), now: NOW, permission: true });
    expect(ready.kind).toBe("ready");
    expect(ready.title).toBe("Ready");

    const read = optionsView({ state: state({ tools: [READ_TOOL] }), now: NOW, permission: true });
    expect(read.kind).toBe("read-only");
    expect(read.title).toBe("Can list folders but not save");
    expect(read.detail).toContain("marks:write");

    const write = optionsView({ state: state({ tools: [WRITE_TOOL] }), now: NOW, permission: true });
    expect(write.kind).toBe("write-only");
    expect(write.title).toBe("Can save but not list folders");
    expect(write.detail).toContain("marks:read");

    const waiting = optionsView({ state: state({ tools: [], request }), now: NOW, permission: true });
    expect(waiting.kind).toBe("waiting");
    expect(waiting.title).toBe("Waiting for approval");
  });

  it("shows Waiting with Open approval page and Ask again until it expires", () => {
    const request = { url: `${ORIGIN}/oauth/consent/1`, request: "1", expires: NOW + 60_000 };
    const before = optionsView({ state: state({ request }), now: NOW, permission: true });
    expect(before.kind).toBe("waiting");
    expect(before.actions.openApproval).toBe(true);
    expect(before.actions.askAgain).toBe(true);
    expect(before.actions.checkAgain).toBe(true);

    const after = optionsView({ state: state({ request }), now: NOW + 60_000, permission: true });
    expect(after.kind).toBe("expired");
    expect(after.title).toBe("Request expired");
    expect(after.actions.askAgain).toBe(true);
    expect(after.actions.openApproval).toBe(false);
  });

  it("says Sign in again when the tokens are gone", () => {
    const view = optionsView({ state: state({ tokens: undefined }), now: NOW, permission: true });
    expect(view.kind).toBe("signed-out");
    expect(view.title).toBe("Sign in again");
    expect(view.actions.connect).toBe(true);
    expect(view.detail).toBeUndefined();
  });

  it("reports a failed revoke when signed out", () => {
    const view = optionsView({
      state: state({ tokens: undefined }),
      now: NOW,
      permission: true,
      revokeFailed: true,
    });
    expect(view.detail).toContain("lodge was not told");
  });
});

describe("a failed fresh open", () => {
  it("keeps the cached recovery actions and the error", () => {
    const ready = optionsAfterOpenFailure({
      state: state({ tools: [READ_TOOL, WRITE_TOOL] }),
      now: NOW,
      permission: true,
      message: "lodge could not be reached",
    });
    expect(ready.kind).toBe("ready");
    expect(ready.detail).toContain("lodge could not be reached");
    expect(ready.actions.checkAgain).toBe(true);
    expect(ready.actions.signOut).toBe(true);

    const signedOut = optionsAfterOpenFailure({
      state: state({ tokens: undefined }),
      now: NOW,
      permission: true,
      message: "lodge could not be reached",
    });
    expect(signedOut.kind).toBe("signed-out");
    expect(signedOut.actions.connect).toBe(true);
    expect(signedOut.detail).toContain("lodge could not be reached");
  });
});
