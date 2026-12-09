import { type RefObject, useEffect, useRef } from "react";

/** A modal dialog closed by its button, Escape or the × — the platform's own behavior. The
 * effect is what opens and closes it from this component's state. `focus` is the field the dialog
 * should open on, where it has one: showModal focuses the dialog itself, which leaves the first
 * keystroke with nowhere to go. */
export function useDialog(
  open: boolean,
  focus?: RefObject<HTMLElement | null>,
): RefObject<HTMLDialogElement | null> {
  const ref = useRef<HTMLDialogElement>(null);
  // What had the keyboard when it opened: the "Edit…" it belongs to, which is where it goes back
  // to. showModal() focuses the dialog itself, and a close leaves the focus on whatever the page
  // last had — often the terminal in a page behind.
  const opener = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      dialog.showModal();
      focus?.current?.focus();
    }
    if (!open && dialog.open) {
      dialog.close();
      const target = opener.current;
      opener.current = null;
      if (target !== null && target.isConnected) target.focus({ preventScroll: true });
    }
  }, [open, focus]);
  return ref;
}
