import { isRecord, READ_TOOL, WRITE_TOOL } from "./state";

// The popup's states, in the order it shows them: a missing sign-in or host
// permission first, then the tab and the 2 approvals, then Save.
export type PopupKind = "signin" | "permission" | "not-http" | "missing-read" | "missing-write" | "ready";

export interface PopupInput {
  url: string | undefined;
  signedIn: boolean;
  permission: boolean;
  tools: string[];
}

export interface PopupView {
  kind: PopupKind;
  // The line above the form. It names the missing approval, or the state.
  message: string;
  save: boolean;
  // optionsLink is true when the popup offers a link to the options page.
  optionsLink: boolean;
}

// isSavableUrl admits only http and https, the schemes frostmarks stores.
export function isSavableUrl(url: string | undefined): boolean {
  if (!url) return false;
  try {
    const { protocol } = new URL(url);
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}

// missingApproval is the first approval the tool list lacks, in the order the
// save needs them: list the folders, then create the bookmark.
export function missingApproval(tools: string[]): string | undefined {
  if (!tools.includes(READ_TOOL)) return "marks:read";
  if (!tools.includes(WRITE_TOOL)) return "marks:write";
  return undefined;
}

export function popupView({ url, signedIn, permission, tools }: PopupInput): PopupView {
  if (!signedIn) {
    return { kind: "signin", message: "Sign in again", save: false, optionsLink: true };
  }
  if (!permission) {
    return { kind: "permission", message: "Needs permission for lodge", save: false, optionsLink: true };
  }
  if (!isSavableUrl(url)) {
    return { kind: "not-http", message: "Only an http or https page can be saved.", save: false, optionsLink: false };
  }
  const missing = missingApproval(tools);
  if (missing === "marks:read") {
    return {
      kind: "missing-read",
      message: "The marks:read approval is missing. Approve it on the options page.",
      save: false,
      optionsLink: true,
    };
  }
  if (missing === "marks:write") {
    return {
      kind: "missing-write",
      message: "The marks:write approval is missing. Approve it on the options page.",
      save: false,
      optionsLink: true,
    };
  }
  return { kind: "ready", message: "Save this page to frostmarks.", save: true, optionsLink: false };
}

// startFolder is the design's rule: the folder used last, or / when the list
// no longer holds it (a moved or deleted folder looks the same as none).
export function startFolder(lastFolder: string | undefined, folders: string[]): string {
  if (lastFolder !== undefined && folders.includes(lastFolder)) return lastFolder;
  return "/";
}

export interface FoldersReply {
  folders: string[];
  lastFolder?: string;
}

export interface FolderListOk {
  ok: true;
  list: FoldersReply;
}

export interface FolderListError {
  ok: false;
  message: string;
}

export type FolderList = FolderListOk | FolderListError;

// folderList parses the background's wire answer once, into the typed list the
// popup renders. A failure keeps the background's own text, which is what the
// popup shows instead of a picker.
export function folderList(reply: unknown): FolderList {
  if (!isRecord(reply) || reply.ok !== true) {
    const message =
      isRecord(reply) && typeof reply.message === "string" && reply.message.trim() !== ""
        ? reply.message
        : "The folders could not be listed.";
    return { ok: false, message };
  }
  const folders = Array.isArray(reply.folders)
    ? reply.folders.filter((folder): folder is string => typeof folder === "string")
    : [];
  if (!folders.includes("/")) folders.unshift("/");
  const lastFolder = typeof reply.lastFolder === "string" ? reply.lastFolder : undefined;
  return { ok: true, list: { folders, lastFolder } };
}

export interface SaveResult {
  // text is the result line under Save.
  text: string;
  // reload is true when the popup asks the background for the folders again.
  reload: boolean;
  optionsLink: boolean;
}

// saveResult maps the background's answer to the design's result line. A
// failure after the send is not a failure to save: the app may have run it,
// so the popup says so and does not offer a retry of the same call.
export function saveResult(reply: unknown): SaveResult {
  if (isRecord(reply) && reply.ok === true) {
    const folder = typeof reply.folder === "string" ? reply.folder : "/";
    return { text: `Saved to ${folder}`, reload: false, optionsLink: false };
  }
  const code = isRecord(reply) && typeof reply.code === "string" ? reply.code : "error";
  const message = isRecord(reply) && typeof reply.message === "string" ? reply.message : "Something went wrong";
  if (code === "not-sure") {
    return { text: "Not sure it was saved; check frostmarks", reload: true, optionsLink: false };
  }
  if (code === "signin-required" || code === "refresh-refused") {
    return { text: "Sign in again", reload: false, optionsLink: true };
  }
  if (code === "needs-permission") {
    return { text: "Needs permission for lodge", reload: false, optionsLink: true };
  }
  // An error keeps the popup open and reloads the folders, so a changed
  // grant, such as a revoked marks:read, shows in the picker.
  return { text: message, reload: true, optionsLink: false };
}

export interface PopupActions {
  send(op: string, extra?: Record<string, unknown>): Promise<unknown>;
}

export interface SaveInput {
  url: string;
  title: string;
  folder: string;
}

// saveWith saves the tab and, after an error, reloads the folders. It is the
// popup's whole save path, so the tests drive it with no page. A reload that
// fails is reported as such, and never replaces the save's own error.
export async function saveWith(
  actions: PopupActions,
  input: SaveInput,
): Promise<{ result: SaveResult; folders?: FolderList }> {
  const reply = await actions.send("saveBookmark", { ...input });
  const result = saveResult(reply);
  if (!result.reload) return { result };
  let reloaded: unknown;
  try {
    reloaded = await actions.send("folders");
  } catch (error) {
    return { result, folders: { ok: false, message: error instanceof Error ? error.message : String(error) } };
  }
  return { result, folders: folderList(reloaded) };
}
