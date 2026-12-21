import { type JSX, useEffect, useRef, useState } from "react";
import { DiskBrowser } from "./DiskBrowser.tsx";
import { useConfirmShortcut } from "../../app-root/keyboard/confirmShortcut.ts";

/**
 * Modal directory chooser for the settings page: the disk's directories in the file browser, with
 * the directory the cursor is on (or, with none, the folder the tree starts from) as the choice.
 * Enter or a double-click on a directory chooses it too.
 *
 * It opens on the field's own value when it has one, and otherwise on the repositories directory
 * the server resolves for the workspace — so an empty field first shows the place browsing would
 * start anyway, which is usually the one to extend.
 */
export function DirectoryPicker({
  open,
  onClose,
  onChoose,
  path,
  workspace,
}: {
  open: boolean;
  onClose: () => void;
  onChoose: (path: string) => void;
  /** The field's value: where to open. The server expands `~` and rejects anything relative. */
  path?: string;
  /** Which context's repositories directory to open on when the field is empty. */
  workspace?: string;
}): JSX.Element {
  const ref = useRef<HTMLDialogElement>(null);
  // The directory the picker is on: what "Use this directory" chooses.
  const [place, setPlace] = useState<string | null>(null);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
    if (open) setPlace(null);
  }, [open]);

  const choose = (directory: string): void => {
    onChoose(directory);
    onClose();
  };

  // Ctrl+Enter is "Use this directory": the answer the dialog was opened for.
  useConfirmShortcut(ref, open, () => {
    if (place !== null) choose(place);
  });

  return (
    <dialog ref={ref} className="wide directory-picker" onCancel={onClose} onClose={onClose}>
      <h3>Choose a directory</h3>
      {/* Mounted only while open, so each opening starts where the field says. */}
      {open && (
        <DiskBrowser
          path={path}
          workspace={workspace}
          label="Directories"
          leaderGroup="directory-picker"
          autoFocus
          onPlace={setPlace}
          onPick={choose}
        />
      )}
      {place !== null && (
        <p className="hint">
          Choosing sets the field to <code>{place}</code>.
        </p>
      )}
      <div className="dialog-actions">
        <button type="button" onClick={onClose}>
          Cancel
        </button>
        <button
          type="button"
          className="primary"
          disabled={place === null}
          onClick={() => place !== null && choose(place)}
        >
          Use this directory
          <kbd className="key-hint" aria-hidden="true">
            Ctrl+Enter
          </kbd>
        </button>
      </div>
    </dialog>
  );
}
