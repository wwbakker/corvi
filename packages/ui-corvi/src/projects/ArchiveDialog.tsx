/** What archiving a project does, asked before it is done. */
import type { JSX } from "react";

import { useConfirmShortcut } from "../app-root/keyboard/confirmShortcut.ts";
import { useDialog } from "../app-root/ui/useDialog.ts";

/** Mounted while it is open. */
export function ArchiveDialog({
  title,
  open,
  onArchive,
  onClose,
}: {
  readonly title: string;
  /** How many of its changes are not finished. */
  readonly open: number;
  readonly onArchive: () => void;
  readonly onClose: () => void;
}): JSX.Element {
  const ref = useDialog(true);
  useConfirmShortcut(ref, true, onArchive);
  return (
    <dialog ref={ref} aria-label="Archive the project" onClose={onClose}>
      <h3>Archive {title}?</h3>
      <p>
        Its files and their history stay, to read. No terminal opens in it, its feedback is not picked up and
        its schedules do not run, until you take it out of the archive.
      </p>
      {open > 0 && (
        <p>
          {open === 1 ? "1 of its changes is" : `${open} of its changes are`} still open. Archiving leaves{" "}
          {open === 1 ? "it as it is" : "them as they are"}.
        </p>
      )}
      <div className="dialog-actions">
        <button type="button" onClick={onClose}>
          Cancel
        </button>
        <button type="button" className="primary" onClick={onArchive}>
          Archive
          <kbd className="key-hint" aria-hidden="true">
            Ctrl+Enter
          </kbd>
        </button>
      </div>
    </dialog>
  );
}
