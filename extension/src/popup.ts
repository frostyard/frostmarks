import { browserApi } from "./browser";
import {
  type FolderList,
  type FoldersReply,
  folderList,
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
// Save and the picker stay off until a folder list has rendered, so no save
// can run with an empty folder.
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
// foldersReady is true only after a folder list rendered: Save waits for it.
let foldersReady = false;

function setReadiness(): void {
  const enabled = view.save && foldersReady;
  save.disabled = !enabled;
  folder.disabled = !enabled;
}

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
  setReadiness();
}

// renderFolders draws a parsed list and starts on the folder it kept, or on
// the last one, or on /.
function renderFolders(list: FoldersReply, preferred?: string): void {
  folder.replaceChildren(
    ...list.folders.map((path) => {
      const option = document.createElement("option");
      option.value = path;
      option.textContent = path;
      return option;
    }),
  );
  const kept = preferred !== undefined && list.folders.includes(preferred) ? preferred : undefined;
  folder.value = kept ?? startFolder(list.lastFolder, list.folders);
  foldersReady = list.folders.length > 0;
  setReadiness();
}

// failFolders shows the background's own text and turns Save off: a picker
// with no list cannot offer a folder, so the save fails closed.
function failFolders(message: string): void {
  foldersReady = false;
  folder.replaceChildren();
  result.textContent = message;
  setReadiness();
}

async function loadFolders(preferred?: string): Promise<boolean> {
  let reply: Reply;
  try {
    reply = await send("folders");
  } catch (error) {
    failFolders(error instanceof Error ? error.message : String(error));
    return false;
  }
  const list = folderList(reply);
  if (!list.ok) {
    failFolders(list.message);
    return false;
  }
  renderFolders(list.list, preferred);
  return true;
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
  // A save needs a rendered folder: an empty value never reaches the app.
  const chosen = folder.value;
  if (!view.save || !foldersReady || chosen === "") return;
  const url = urlLine.textContent ?? "";
  void (async () => {
    save.disabled = true;
    folder.disabled = true;
    result.textContent = "";
    try {
      const outcome = await saveWith(
        { send: (op, extra) => send(op, extra) },
        { url, title: title.value.trim(), folder: chosen },
      );
      result.textContent = outcome.result.text;
      if (outcome.result.optionsLink) {
        renderView({ ...view, message: outcome.result.text, save: false, optionsLink: true });
        return;
      }
      if (outcome.folders?.ok === true) {
        // Keep the chosen folder when the reload still lists it.
        renderFolders(outcome.folders.list, chosen);
      } else if (outcome.folders !== undefined) {
        // The reload failed: keep the save's own error, and fail closed.
        failFolders(outcome.result.text);
      }
    } finally {
      setReadiness();
    }
  })();
});

void open();
