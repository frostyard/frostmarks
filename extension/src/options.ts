import { browserApi } from "./browser";
import { requestHostPermission } from "./permission";
import { isRecord } from "./state";

// The options page runs setup through the background. P2-S1's later slice
// adds the access request and every planned user state.
const api = browserApi();

function byId<T extends HTMLElement>(id: string): T {
  const found = document.getElementById(id);
  if (!found) throw new Error(`the options page has no #${id}`);
  return found as T;
}

const address = byId<HTMLInputElement>("address");
const connect = byId<HTMLButtonElement>("connect");
const signOut = byId<HTMLButtonElement>("sign-out");
const status = byId("status");

interface Reply {
  ok?: boolean;
  message?: string;
  state?: { origin?: string; tools?: string[] };
  permission?: boolean;
}

async function send(op: string, extra: Record<string, unknown> = {}): Promise<Reply> {
  const reply: unknown = await api.runtime.sendMessage({ op, ...extra });
  return isRecord(reply) ? (reply as Reply) : { ok: false, message: "no answer" };
}

function render(reply: Reply): void {
  if (!reply.ok) status.textContent = reply.message ?? "Something went wrong";
  else if (reply.message) status.textContent = reply.message;
  else if (!reply.permission) status.textContent = "Needs permission for lodge";
  else status.textContent = reply.state?.tools?.length ? "Ready" : "Not set up yet";
}

async function refresh(): Promise<void> {
  const reply = await send("load");
  if (reply.state?.origin) address.value = reply.state.origin;
  render(reply);
}

connect.addEventListener("click", () => {
  // The permission call must happen synchronously inside this user action:
  // Firefox opens its prompt only in that window.
  let permission: ReturnType<typeof requestHostPermission>;
  try {
    permission = requestHostPermission(api, address.value);
  } catch (error) {
    status.textContent = error instanceof Error ? error.message : String(error);
    return;
  }
  void (async () => {
    connect.disabled = true;
    try {
      const set = await send("setAddress", { address: address.value });
      if (!set.ok || !(await permission.granted)) {
        render(set.ok ? { ...set, permission: false } : set);
        return;
      }
      render(await send("connect"));
    } finally {
      connect.disabled = false;
    }
  })();
});

signOut.addEventListener("click", () => {
  void (async () => {
    const reply = await send("signOut");
    status.textContent = reply.ok ? "Signed out here" : (reply.message ?? "Something went wrong");
  })();
});

void refresh();
