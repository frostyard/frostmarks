import { browserApi } from "./browser";
import { requestHostPermission } from "./permission";
import { isRecord } from "./state";

// The options page runs setup through the background and shows its state.
// P2-S1's later slice adds the access request and every planned user state.
const api = browserApi();

function element(id: string): HTMLElement {
  const found = document.getElementById(id);
  if (!found) throw new Error(`the options page has no #${id}`);
  return found;
}

const address = element("address") as HTMLInputElement;
const connect = element("connect") as HTMLButtonElement;
const signOut = element("sign-out") as HTMLButtonElement;
const status = element("status");

interface Reply {
  ok?: boolean;
  code?: string;
  message?: string;
  step?: string;
  state?: { origin?: string; tools?: string[] };
  permission?: boolean;
  granted?: boolean;
}

async function send(op: string, extra: Record<string, unknown> = {}): Promise<Reply> {
  const reply: unknown = await api.runtime.sendMessage({ op, ...extra });
  return isRecord(reply) ? (reply as Reply) : { ok: false, message: "no answer" };
}

function show(text: string): void {
  status.textContent = text;
}

function render(reply: Reply): void {
  if (!reply.ok) {
    show(reply.message ?? "Something went wrong");
    return;
  }
  if (!reply.permission) show("Needs permission for lodge");
  else if (reply.state?.tools?.length) show("Ready");
  else show("Not set up yet");
}

async function refresh(): Promise<void> {
  const reply = await send("load");
  if (reply.state?.origin) address.value = reply.state.origin;
  render(reply);
}

connect.addEventListener("click", () => {
  // The permission call must happen synchronously inside this user action:
  // Firefox opens its prompt only in that window. The address is read with the
  // same rule as the background before anything is awaited.
  let permission: ReturnType<typeof requestHostPermission>;
  try {
    permission = requestHostPermission(api, address.value);
  } catch (error) {
    show(error instanceof Error ? error.message : String(error));
    return;
  }
  void (async () => {
    connect.disabled = true;
    try {
      const addressReply = await send("setAddress", { address: address.value });
      if (!addressReply.ok) {
        render(addressReply);
        return;
      }
      if (!(await permission.granted)) {
        show("Needs permission for lodge");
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
    if (reply.ok) show("Signed out here");
    else render(reply);
  })();
});

void refresh();
