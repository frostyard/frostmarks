// PromptSheet.tsx asks for 1 text, such as a folder's path, and shows why the
// call failed while it stays open.

import { Sheet } from "@frostyard/frostui/react";
import { type FormEvent, useState } from "react";
import { TextField } from "./fields";
import { BUTTON, PRIMARY } from "./ui";
import { useSheetSubmit } from "./useSheetSubmit";

/** PromptSheet is a sheet with 1 text field and the submit button. */
export function PromptSheet({
  title,
  label,
  initial,
  submit,
  onSubmit,
  onClose,
}: {
  title: string;
  /** The field's accessible name. */
  label: string;
  initial: string;
  /** The submit button's text. */
  submit: string;
  /** The call: its failure's text stays in the sheet. */
  onSubmit: (text: string) => Promise<void>;
  onClose: () => void;
}) {
  const [text, setText] = useState(initial);
  const { error, busy, run } = useSheetSubmit(onClose);

  /** submit runs the call and keeps the page. */
  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    void run(() => onSubmit(text.trim()));
  };

  return (
    <Sheet title={title} onClose={onClose} closeOnOverlay={false} initialFocus="first">
      <form className="flex flex-col gap-3" onSubmit={handleSubmit}>
        <TextField label={label} value={text} onChange={setText} />
        {error === null ? null : (
          <p role="alert" className="text-primary">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <button type="button" className={BUTTON} onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className={PRIMARY} disabled={busy || text.trim() === ""}>
            {submit}
          </button>
        </div>
      </form>
    </Sheet>
  );
}
