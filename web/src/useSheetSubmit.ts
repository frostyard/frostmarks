// useSheetSubmit.ts holds what ConfirmSheet and PromptSheet share: 1 busy
// flag, 1 failure text, and the close when the call succeeds.

import { useState } from "react";
import { errorText } from "./api";

/** SheetSubmit is 1 sheet's call and the state that it reports. */
export interface SheetSubmit {
  /** The failure's text, while the sheet shows it. */
  error: string | null;
  /** A call is pending, so the sheet's button is disabled. */
  busy: boolean;
  /** run awaits the call, and closes the sheet when it succeeds. */
  run: (submit: () => Promise<void>) => Promise<void>;
}

/** useSheetSubmit makes the submission state of a sheet that onClose closes. */
export function useSheetSubmit(onClose: () => void): SheetSubmit {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  /** run awaits the call, and closes the sheet when it succeeds. */
  const run = async (submit: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await submit();
      onClose();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return { error, busy, run };
}
