import { type ExtensionState, READ_TOOL, WRITE_TOOL } from "./state";

export type OptionsKind =
  | "address"
  | "permission"
  | "signed-out"
  | "ready"
  | "read-only"
  | "write-only"
  | "waiting"
  | "expired"
  | "request";

export interface OptionsActions {
  connect: boolean;
  openApproval: boolean;
  askAgain: boolean;
  checkAgain: boolean;
  signOut: boolean;
}

export interface OptionsView {
  kind: OptionsKind;
  title: string;
  detail?: string;
  actions: OptionsActions;
}

export interface ViewInput {
  state: ExtensionState;
  now: number;
  permission: boolean;
  revokeFailed?: boolean;
}

function actions(patch: Partial<OptionsActions> = {}): OptionsActions {
  return { connect: false, openApproval: false, askAgain: false, checkAgain: false, signOut: false, ...patch };
}

// optionsView is the design's states, in the order the page shows them. A
// pending request stays Waiting until its expiry, then becomes Request
// expired; both offer Ask again. The page never polls.
export function optionsView({ state, now, permission, revokeFailed }: ViewInput): OptionsView {
  if (!state.origin) {
    return {
      kind: "address",
      title: "Connect to lodge",
      detail: "Enter lodge's address, then Connect.",
      actions: actions({ connect: true }),
    };
  }
  if (!permission) {
    return {
      kind: "permission",
      title: "Needs permission for lodge",
      detail: "Connect asks for the host permission again. The tokens are kept.",
      actions: actions({ connect: true }),
    };
  }
  if (!state.tokens) {
    return {
      kind: "signed-out",
      title: "Sign in again",
      detail: revokeFailed
        ? "Signed out here. lodge was not told: revoke the client on lodge's grants page."
        : undefined,
      actions: actions({ connect: true }),
    };
  }
  const tools = state.tools ?? [];
  const read = tools.includes(READ_TOOL);
  const write = tools.includes(WRITE_TOOL);
  if (read && write) {
    return {
      kind: "ready",
      title: "Ready",
      detail: "Both approvals are in place. The toolbar button saves the current tab.",
      actions: actions({ checkAgain: true, signOut: true }),
    };
  }
  if (read !== write) {
    return {
      kind: read ? "read-only" : "write-only",
      title: read ? "Can list folders but not save" : "Can save but not list folders",
      detail: `The ${read ? "marks:write" : "marks:read"} approval is missing.`,
      actions: actions({ askAgain: true, checkAgain: true, signOut: true }),
    };
  }
  const request = state.request;
  if (request && now < request.expires) {
    return {
      kind: "waiting",
      title: "Waiting for approval",
      detail: "Open the approval page, or check again after the admin decides.",
      actions: actions({ openApproval: true, askAgain: true, checkAgain: true, signOut: true }),
    };
  }
  if (request) {
    return {
      kind: "expired",
      title: "Request expired",
      detail: "Ask again makes a new access request.",
      actions: actions({ askAgain: true, checkAgain: true, signOut: true }),
    };
  }
  return {
    kind: "request",
    title: "Request access to frostmarks",
    detail: "Ask again opens a new access request for marks:read and marks:write on /.",
    actions: actions({ askAgain: true, checkAgain: true, signOut: true }),
  };
}

// optionsAfterOpenFailure keeps the cached state's recovery actions when a
// fresh open cannot reach lodge. It shows the error as the detail, or before
// the state's own detail, and never hides Check again, Sign out or Connect.
export function optionsAfterOpenFailure(input: ViewInput & { message: string }): OptionsView {
  const view = optionsView(input);
  return {
    ...view,
    detail: view.detail ? `${input.message} ${view.detail}` : input.message,
  };
}
