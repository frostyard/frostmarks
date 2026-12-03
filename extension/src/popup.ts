import { browserApi } from "./browser";
import {
  type FoldersReply,
  foldersFrom,
  isSavableUrl,
  type PopupView,
  popupView,
  saveWith,
  startFolder,
} from "./popup-state";
import { isRecord } from "./state";

// The popup reads the active tab, asks the background for the approvals, the
// folders and the last folder, and saves through marks_create_bookmark. It
// never holds a token: the background is the only part that talks to lodge.
const api = browserApi();

interface Reply {
  ok?: boolean;
  code?: string;
  message?: string;
  signedIn?: boolean;
  permission?: boolean;
  tools?: string[];
  lastFolder?: string;
}

function element<T extends HTMLElement>(id: string): T {
  const found = document.getElementById(id);
  if (!found) throw new Error(`the popup has no #${id}`);
  return found as T;
}

const title = element<HTMLInputElement>("title");
const urlLine = element("url");
const folder = element<HTMLSelectElement>("folder");
const save = element<HTMLButtonElement>("save");
const note = element("note");
const result = element("result");

async function send(op: string, extra: Record<string, unknown> = {}): Promise<Reply> {
  const reply: unknown = await api.runtime.sendMessage({ op, ...extra });
  return isRecord(reply) ? (reply as Reply) : { ok: false, message: "no answer" };
}

let view: PopupView = popupView({ url: undefined, signedIn: false, permission: false, tools: [] });

function renderView(next: PopupView): void {
  view = next;
  note.replaceChildren();
  note.textContent = view.message;
  if (view.optionsLink) {
    const link = document.createElement("a");
    link.href = api.runtime.getURL("options.html");
    link.target = "_blank";
    link.rel = "noreferrer";
    link.textContent = "Open the options page";
    note.append(" ", link);
  }
  save.disabled = !view.save;
  folder.disabled = !view.save;
}

function renderFolders(reply: unknown, preferredFolder?: string): void {
  const { folders, lastFolder }: FoldersReply = foldersFrom(reply);
  folder.replaceChildren(
    ...folders.map((path) => {
      const option = document.createElement("option");
      option.value = path;
      option.textContent = path;
      return option;
    }),
  );
  const chosen = preferredFolder !== undefined && folders.includes(preferredFolder) ? preferredFolder : undefined;
  folder.value = chosen ?? startFolder(lastFolder, folders);
}

async function loadFolders(preferredFolder?: string): Promise<void> {
  renderFolders(await send("folders"), preferredFolder);
}

async function open(): Promise<void> {
  const tabs = await api.tabs.query({ active: true, currentWindow: true });
  const tab = tabs[0];
  const reply = await send("popup");
  title.value = tab?.title ?? "";
  urlLine.textContent = tab?.url ?? "";
  renderView(
    popupView({
      url: tab?.url,
      signedIn: reply.ok === true && reply.signedIn === true,
      permission: reply.ok === true && reply.permission === true,
      tools: Array.isArray(reply.tools) ? reply.tools.filter((tool): tool is string => typeof tool === "string") : [],
    }),
  );
  if (view.save && isSavableUrl(tab?.url)) await loadFolders();
}

save.addEventListener("click", () => {
  const url = urlLine.textContent ?? "";
  void (async () => {
    save.disabled = true;
    result.textContent = "";
    try {
      const outcome = await saveWith(
        { send: (op, extra) => send(op, extra) },
        { url, title: title.value.trim(), folder: folder.value },
      );
      result.textContent = outcome.result.text;
      if (outcome.folders) renderFolders(outcome.folders, folder.value);
      if (outcome.result.optionsLink) {
        renderView({ ...view, message: outcome.result.text, save: false, optionsLink: true });
      }
    } finally {
      save.disabled = !view.save;
    }
  })();
});

void open();
