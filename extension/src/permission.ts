import { hostPattern, lodgeOrigin } from "./address";
import type { BrowserApi } from "./browser";

export interface HostPermissionRequest {
  origin: string;
  pattern: string;
  granted: Promise<boolean>;
}

// requestHostPermission reads the address with the same rule as the
// background and calls permissions.request synchronously, before any await.
// Firefox admits the prompt only inside the click handler's user-action
// window, so the options page must call this first, not the background.
export function requestHostPermission(api: BrowserApi, raw: string): HostPermissionRequest {
  const origin = lodgeOrigin(raw);
  const pattern = hostPattern(origin);
  const granted = api.permissions.request({ origins: [pattern] });
  return { origin, pattern, granted };
}
