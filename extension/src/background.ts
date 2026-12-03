import { browserApi } from "./browser";
import { ServiceError } from "./errors";
import { ExtensionService } from "./service";
import { isRecord } from "./state";

// The background is the only part of the extension that talks to lodge. It
// holds the setup state, the tokens and (later) the MCP session, and answers
// the options page's messages.
const api = browserApi();
const service = new ExtensionService({ api });
let loading: Promise<void> | null = null;

function ready(): Promise<void> {
  loading ??= service.load().then(() => undefined);
  return loading;
}

function failure(error: unknown): { ok: false; code: string; message: string } {
  if (error instanceof ServiceError) return { ok: false, code: error.code, message: error.message };
  return { ok: false, code: "error", message: error instanceof Error ? error.message : String(error) };
}

async function snapshot() {
  return {
    state: service.current,
    step: service.step,
    permission: await service.hasPermission(),
  };
}

async function handle(raw: unknown): Promise<unknown> {
  await ready();
  if (!isRecord(raw) || typeof raw.op !== "string") {
    return { ok: false, code: "message", message: "no operation" };
  }
  try {
    switch (raw.op) {
      case "load":
        return { ok: true, ...(await snapshot()) };
      case "openOptions": {
        // A user's open reads the tools fresh; an internal re-render uses load.
        const fresh = await service.refreshOnOpen();
        return { ok: true, tools: fresh, ...(await snapshot()) };
      }
      case "setAddress": {
        if (typeof raw.address !== "string") return { ok: false, code: "address", message: "no address" };
        const result = await service.setAddress(raw.address);
        return { ok: true, ...result, ...(await snapshot()) };
      }
      case "permission":
        return { ok: true, granted: await service.hasPermission() };
      case "requestPermission":
        return { ok: true, granted: await service.requestPermission() };
      case "connect":
        return { ok: true, ...(await service.connect()), ...(await snapshot()) };
      case "requestAccess":
        return { ok: true, request: await service.requestAccess(), ...(await snapshot()) };
      case "openApproval":
        return { ok: true, opened: await service.openApproval() };
      case "checkTools":
        return { ok: true, tools: await service.checkTools(), ...(await snapshot()) };
      case "popup":
        return { ok: true, ...(await service.popupState()) };
      case "folders":
        return { ok: true, folders: await service.listFolders(), lastFolder: service.current.lastFolder };
      case "saveBookmark": {
        // An empty folder is not a folder: refuse it here, before any call.
        if (typeof raw.url !== "string" || typeof raw.folder !== "string" || raw.folder === "") {
          return { ok: false, code: "message", message: "no bookmark" };
        }
        const folder = await service.createBookmark({
          url: raw.url,
          title: typeof raw.title === "string" ? raw.title : "",
          folder: raw.folder,
        });
        return { ok: true, folder };
      }
      case "signOut":
        return { ok: true, ...(await service.signOut()), ...(await snapshot()) };
      default:
        return { ok: false, code: "message", message: `unknown operation ${raw.op}` };
    }
  } catch (error) {
    return failure(error);
  }
}

api.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  void handle(message).then(sendResponse);
  return true;
});
