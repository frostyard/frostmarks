// Sheets.test.tsx checks what ConfirmSheet and PromptSheet do with an async
// call: the pending button, the failure and its retry, and what closes the
// sheet.

import { Code, ConnectError } from "@connectrpc/connect";
import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ConfirmSheet } from "./ConfirmSheet";
import { PromptSheet } from "./PromptSheet";

/** Deferred is a promise that the test settles when it chooses. */
interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(reason: unknown): void;
}

/** deferred returns a promise and the 2 functions that settle it. */
function deferred<T>(): Deferred<T> {
  const settle: { resolve?: (value: T) => void; reject?: (reason: unknown) => void } = {};
  const promise = new Promise<T>((resolve, reject) => {
    settle.resolve = resolve;
    settle.reject = reject;
  });
  return {
    promise,
    resolve: (value) => settle.resolve?.(value),
    reject: (reason) => settle.reject?.(reason),
  };
}

/** renderConfirm draws a ConfirmSheet that runs 1 call. */
function renderConfirm(onConfirm: () => Promise<void>, onClose: () => void) {
  render(
    <ConfirmSheet
      title="Delete bookmark"
      description="Delete the bookmark?"
      confirmLabel="Delete"
      onConfirm={onConfirm}
      onClose={onClose}
    />,
  );
  return screen.getByRole("button", { name: "Delete" }) as HTMLButtonElement;
}

/** renderPrompt draws a PromptSheet that sends 1 text. */
function renderPrompt(initial: string, onSubmit: (text: string) => Promise<void>, onClose: () => void) {
  render(
    <PromptSheet
      title="New folder"
      label="Folder path"
      initial={initial}
      submit="Create"
      onSubmit={onSubmit}
      onClose={onClose}
    />,
  );
  return screen.getByLabelText("Folder path") as HTMLInputElement;
}

describe("ConfirmSheet", () => {
  it("disables the button while the change is pending, and closes after it", async () => {
    const user = userEvent.setup();
    const gate = deferred<void>();
    const onClose = vi.fn();
    const button = renderConfirm(() => gate.promise, onClose);

    await user.click(button);
    expect(button.disabled).toBe(true);
    expect(onClose).not.toHaveBeenCalled();

    await act(async () => {
      gate.resolve();
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("shows the failure's raw text, clears it on the retry, and closes when that succeeds", async () => {
    const user = userEvent.setup();
    const first = deferred<void>();
    const second = deferred<void>();
    const onConfirm = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const onClose = vi.fn();
    const button = renderConfirm(onConfirm, onClose);

    await user.click(button);
    await act(async () => {
      first.reject(new ConnectError("the store is closed", Code.Unavailable));
    });
    expect((await screen.findByRole("alert")).textContent).toBe("the store is closed");
    expect(button.disabled).toBe(false);
    expect(onClose).not.toHaveBeenCalled();

    // The retry clears the failure at once, and the sheet stays while it runs.
    await user.click(button);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(button.disabled).toBe(true);
    expect(onClose).not.toHaveBeenCalled();

    await act(async () => {
      second.resolve();
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("still closes when the change succeeds after a cancel", async () => {
    const user = userEvent.setup();
    const gate = deferred<void>();
    const onClose = vi.fn();
    const button = renderConfirm(() => gate.promise, onClose);

    await user.click(button);
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onClose).toHaveBeenCalledTimes(1);

    // The change was never abandoned: its success closes the sheet again,
    // with the sheet id that it captured.
    await act(async () => {
      gate.resolve();
    });
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("closes when the overlay is clicked", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    renderConfirm(() => Promise.resolve(), onClose);
    const frame = screen.getByRole("alertdialog", { name: "Delete bookmark" });
    const overlay = frame.parentElement;
    if (overlay === null) throw new Error("no overlay");
    await user.click(overlay);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("PromptSheet", () => {
  it("focuses the field when it opens", () => {
    const field = renderPrompt("/work/", () => Promise.resolve(), vi.fn());
    expect(document.activeElement).toBe(field);
  });

  it("sends the trimmed text, and closes only after the call succeeds", async () => {
    const user = userEvent.setup();
    const gate = deferred<void>();
    const onSubmit = vi.fn(() => gate.promise);
    const onClose = vi.fn();
    renderPrompt("/work/", onSubmit, onClose);

    const field = screen.getByLabelText("Folder path");
    await user.clear(field);
    await user.type(field, "  /work/later  ");
    const button = screen.getByRole("button", { name: "Create" }) as HTMLButtonElement;
    expect(button.getAttribute("type")).toBe("submit");
    await user.click(button);

    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledWith("/work/later");
    expect(button.disabled).toBe(true);
    expect(onClose).not.toHaveBeenCalled();

    await act(async () => {
      gate.resolve();
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("cancels the form's native submit event", async () => {
    const gate = deferred<void>();
    const onSubmit = vi.fn(() => gate.promise);
    const onClose = vi.fn();
    renderPrompt("/work/", onSubmit, onClose);
    const button = screen.getByRole("button", { name: "Create" }) as HTMLButtonElement;
    const form = button.closest("form");
    if (form === null) throw new Error("no form");

    // A real bubbling, cancelable submit event, as the browser would dispatch
    // one: the sheet must call preventDefault on it to keep the page.
    const event = new Event("submit", { bubbles: true, cancelable: true });
    fireEvent(form, event);
    expect(event.defaultPrevented).toBe(true);
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledWith("/work/");
    expect(onClose).not.toHaveBeenCalled();

    await act(async () => {
      gate.resolve();
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("disables the button while the text is blank or spaces only", async () => {
    const user = userEvent.setup();
    const button = (() => {
      renderPrompt("", () => Promise.resolve(), vi.fn());
      return screen.getByRole("button", { name: "Create" }) as HTMLButtonElement;
    })();
    expect(button.disabled).toBe(true);

    await user.type(screen.getByLabelText("Folder path"), "   ");
    expect(button.disabled).toBe(true);

    await user.type(screen.getByLabelText("Folder path"), "later");
    expect(button.disabled).toBe(false);
  });

  it("shows the failure's raw text, clears it on the retry, and closes when that succeeds", async () => {
    const user = userEvent.setup();
    const first = deferred<void>();
    const second = deferred<void>();
    const onSubmit = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const onClose = vi.fn();
    renderPrompt("/work/", onSubmit, onClose);
    const button = screen.getByRole("button", { name: "Create" }) as HTMLButtonElement;

    await user.click(button);
    await act(async () => {
      first.reject(new ConnectError("the folder is not empty", Code.FailedPrecondition));
    });
    expect((await screen.findByRole("alert")).textContent).toBe("the folder is not empty");
    expect(button.disabled).toBe(false);
    expect(onClose).not.toHaveBeenCalled();

    await user.click(button);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(button.disabled).toBe(true);

    await act(async () => {
      second.resolve();
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("leaves the sheet open when the overlay is clicked", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    renderPrompt("/work/", () => Promise.resolve(), onClose);
    const frame = screen.getByRole("dialog", { name: "New folder" });
    const overlay = frame.parentElement;
    if (overlay === null) throw new Error("no overlay");
    await user.click(overlay);
    expect(onClose).not.toHaveBeenCalled();
  });
});
