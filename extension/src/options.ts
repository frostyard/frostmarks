import { browserApi } from "./browser";
import { optionsView } from "./options-state";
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

async function send(op: string, extra: Record<string, unknown> = {}): Promise<Reply> {
  const reply: unknown = await api.runtime.sendMessage({ op, ...extra });
  return isRecord(reply) ? (reply as Reply) : { ok: false, message: "no answer" };
}

function showButton(button: HTMLButtonElement, visible: boolean): void {
  button.hidden = !visible;
}

function render(reply: Reply): void {
  if (!reply.ok) {
    status.textContent = reply.message ?? "Something went wrong";
    detail.textContent = "";
    for (const button of [openApproval, askAgain, checkAgain, signOut]) showButton(button, false);
    return;
  }
  const state = reply.state ?? { version: 1 };
  const view = optionsView({
    state,
    now: Date.now(),
    permission: reply.permission ?? false,
    revokeFailed,
  });
  status.textContent = view.title;
  detail.textContent = view.detail ?? "";
  permissionNote.textContent = state.origin ? `Host permission asked for: ${state.origin}` : "";
  showButton(connect, view.actions.connect);
  showButton(openApproval, view.actions.openApproval);
  showButton(askAgain, view.actions.askAgain);
  showButton(checkAgain, view.actions.checkAgain);
  showButton(signOut, view.actions.signOut);
}

async function refresh(): Promise<void> {
  const reply = await send("load");
  if (reply.state?.origin) address.value = reply.state.origin;
  render(reply);
}

async function run(action: () => Promise<void>): Promise<void> {
  try {
    await action();
  } finally {
    await refresh();
  }
}

connect.addEventListener("click", () => {
  void run(async () => {
    const set = await send("setAddress", { address: address.value });
    if (!set.ok) {
      render(set);
      return;
    }
    const permission = await send("requestPermission");
    if (!permission.granted) {
      render({ ...permission, ok: true, state: set.state });
      return;
    }
    const connected = await send("connect");
    if (!connected.ok) {
      render(connected);
      return;
    }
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

void refresh();
