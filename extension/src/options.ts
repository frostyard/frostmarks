import { browserApi } from "./browser";
import { type OptionsView, optionsAfterOpenFailure, optionsView } from "./options-state";
import { requestHostPermission } from "./permission";
import { type ExtensionState, isRecord } from "./state";

// The options page runs setup through the background and shows the design's
// states. It never polls: Check again reads the tool list once.
const api = browserApi();

function element<T extends HTMLElement>(id: string): T {
  const found = document.getElementById(id);
  if (!found) throw new Error(`the options page has no #${id}`);
  return found as T;
}

const address = element<HTMLInputElement>("address");
const connect = element<HTMLButtonElement>("connect");
const signOut = element<HTMLButtonElement>("sign-out");
const openApproval = element<HTMLButtonElement>("open-approval");
const askAgain = element<HTMLButtonElement>("ask-again");
const checkAgain = element<HTMLButtonElement>("check-again");
const status = element("status");
const detail = element("detail");
const permissionNote = element("permission-note");

interface Reply {
  ok?: boolean;
  code?: string;
  message?: string;
  step?: string;
  state?: ExtensionState;
  permission?: boolean;
  granted?: boolean;
  revoked?: boolean;
  revokeFailed?: boolean;
}

let revokeFailed = false;
let notice: string | undefined;

async function send(op: string, extra: Record<string, unknown> = {}): Promise<Reply> {
  const reply: unknown = await api.runtime.sendMessage({ op, ...extra });
  return isRecord(reply) ? (reply as Reply) : { ok: false, message: "no answer" };
}

function showButton(button: HTMLButtonElement, visible: boolean): void {
  button.hidden = !visible;
}

function renderView(view: OptionsView, state: ExtensionState, notice?: string): void {
  status.textContent = notice ?? view.title;
  detail.textContent = view.detail ?? "";
  permissionNote.textContent = state.origin ? `Host permission asked for: ${state.origin}` : "";
  showButton(connect, view.actions.connect);
  showButton(openApproval, view.actions.openApproval);
  showButton(askAgain, view.actions.askAgain);
  showButton(checkAgain, view.actions.checkAgain);
  showButton(signOut, view.actions.signOut);
}

function render(reply: Reply): void {
  if (reply.ok && reply.message) notice = reply.message;
  if (!reply.ok) {
    status.textContent = reply.message ?? "Something went wrong";
    detail.textContent = "";
    for (const button of [connect, openApproval, askAgain, checkAgain, signOut]) showButton(button, false);
    return;
  }
  const state = reply.state ?? { version: 1 };
  const view = optionsView({
    state,
    now: Date.now(),
    permission: reply.permission ?? false,
    revokeFailed,
  });
  renderView(view, state, notice);
}

// loadCached is an internal re-render after an action: it never lists tools.
async function loadCached(): Promise<void> {
  const reply = await send("load");
  if (reply.state?.origin) address.value = reply.state.origin;
  render(reply);
}

// openPage is a user's open: step 5 lists the tools fresh, once, with no poll.
async function openPage(): Promise<void> {
  notice = undefined;
  const reply = await send("openOptions");
  if (reply.state?.origin) address.value = reply.state.origin;
  if (reply.ok) {
    render(reply);
    return;
  }
  // A failed fresh open keeps its error, but the cached state's actions stay
  // available: Check again and Sign out for a session, Connect to sign in.
  const cached = await send("load");
  if (!cached.ok) {
    render(reply);
    return;
  }
  if (cached.state?.origin) address.value = cached.state.origin;
  const state = cached.state ?? { version: 1 };
  renderView(
    optionsAfterOpenFailure({
      state,
      now: Date.now(),
      permission: cached.permission ?? false,
      revokeFailed,
      message: reply.message ?? "lodge could not be reached",
    }),
    state,
  );
}

async function run(action: () => Promise<void>): Promise<void> {
  notice = undefined;
  try {
    await action();
  } finally {
    await loadCached();
  }
}

connect.addEventListener("click", () => {
  notice = undefined;
  // The permission call must happen synchronously inside this user action:
  // Firefox opens its prompt only in that window.
  let permission: ReturnType<typeof requestHostPermission>;
  try {
    permission = requestHostPermission(api, address.value);
  } catch (error) {
    status.textContent = error instanceof Error ? error.message : String(error);
    return;
  }
  void run(async () => {
    const set = await send("setAddress", { address: address.value });
    if (!set.ok) {
      render(set);
      return;
    }
    if (!(await permission.granted)) {
      render({ ...set, permission: false });
      return;
    }
    const connected = await send("connect");
    if (!connected.ok) {
      render(connected);
      return;
    }
    render(connected);
    if (connected.step === "access") {
      const request = await send("requestAccess");
      if (!request.ok) render(request);
    }
  });
});

askAgain.addEventListener("click", () => {
  void run(async () => {
    const reply = await send("requestAccess");
    if (!reply.ok) render(reply);
  });
});

openApproval.addEventListener("click", () => {
  void run(async () => {
    const reply = await send("openApproval");
    if (!reply.ok) render(reply);
  });
});

checkAgain.addEventListener("click", () => {
  void run(async () => {
    const reply = await send("checkTools");
    if (!reply.ok) render(reply);
  });
});

signOut.addEventListener("click", () => {
  void run(async () => {
    const reply = await send("signOut");
    revokeFailed = reply.revokeFailed ?? false;
  });
});

void openPage();
