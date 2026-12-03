import { browserApi } from "./browser";

// The scaffold's background is deliberately inert: setup, credentials and the
// MCP client arrive in later slices. It answers so a message gets an honest
// "not built yet" instead of a closed port.
const api = browserApi();

api.runtime.onMessage.addListener((_message, _sender, sendResponse) => {
  sendResponse({
    ok: false,
    code: "not-implemented",
    message: "Extension setup is not part of this build yet",
  });
  return true;
});
