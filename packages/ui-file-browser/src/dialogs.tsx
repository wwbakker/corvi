/**
 * The browser's two dialogs, both modal `<dialog>`s that own the keyboard while open: the question
 * before a delete, when the host gives none of its own, and "Move to…", which holds a picker over
 * the same root. Escape cancels either.
 */
import { type JSX, type ReactNode, useEffect, useRef } from "react";
import type { FileEntry } from "./provider.ts";

/** How a title names entries: the one entry's name, or how many there are. */
export const namesOf = (entries: readonly FileEntry[]): string =>
  entries.length === 1 ? (entries[0]?.name ?? "") : `${entries.length} items`;

/** At most this many names are listed in a question about several entries. */
const LISTED = 5;

/** Escape while an operation runs: the dialog waits for it. */
const ignore = (): void => undefined;

function Modal({
  label,
  className,
  focus,
  onCancel,
  children,
}: {
  readonly label: string;
  readonly className: string;
  /** The element that has the focus when the dialog opens, by selector: without it the dialog
   * gives it to its first control. */
  readonly focus: string;
  readonly onCancel: () => void;
  readonly children: ReactNode;
}): JSX.Element {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    if (element === null) return;
    if (!element.open) element.showModal();
    element.querySelector<HTMLElement>(focus)?.focus();
    return () => element.close();
  }, [focus]);
  return (
    <dialog
      ref={dialog}
      className={`fb-dialog ${className}`}
      aria-label={label}
      onCancel={(event) => {
        event.preventDefault();
        onCancel();
      }}
      onKeyDown={(event) => event.stopPropagation()}
    >
      {children}
    </dialog>
  );
}

export function DeleteDialog({
  entries,
  onConfirm,
  busy,
  onCancel,
}: {
  readonly entries: readonly FileEntry[];
  readonly onConfirm: () => void;
  /** The delete is running. */
  readonly busy: boolean;
  readonly onCancel: () => void;
}): JSX.Element {
  const named = namesOf(entries);
  const folders = entries.some((entry) => entry.kind === "directory");
  return (
    <Modal
      label={`Delete ${named}`}
      className="fb-delete-dialog"
      focus=".fb-danger"
      // While the delete runs, the dialog stays: its answer is this dialog's to show.
      onCancel={busy ? ignore : onCancel}
    >
      <h2 className="fb-dialog-title">Delete {named}?</h2>
      {entries.length > 1 && (
        <ul className="fb-dialog-list">
          {entries.slice(0, LISTED).map((entry) => (
            <li key={entry.path}>
              <code>{entry.path}</code>
            </li>
          ))}
          {entries.length > LISTED && <li>and {entries.length - LISTED} more</li>}
        </ul>
      )}
      <p className="fb-dialog-text">
        {folders
          ? `${entries.length === 1 ? "The folder" : "Each folder"} and everything in it are deleted. This cannot be undone.`
          : "This cannot be undone."}
      </p>
      <div className="fb-dialog-buttons">
        <button type="button" disabled={busy} onClick={onCancel}>
          Cancel
        </button>
        <button type="button" className="fb-danger" disabled={busy} onClick={onConfirm}>
          Delete
        </button>
      </div>
    </Modal>
  );
}

export function MoveDialog({
  entries,
  target,
  error,
  onMove,
  busy,
  onCancel,
  children,
}: {
  readonly entries: readonly FileEntry[];
  /** The folder the picker points at now; `""` is the root. */
  readonly target: string;
  readonly error: string | null;
  readonly onMove: () => void;
  /** The move is running. */
  readonly busy: boolean;
  readonly onCancel: () => void;
  /** The picker: a browser over the same root in directories-only mode. */
  readonly children: ReactNode;
}): JSX.Element {
  return (
    <Modal
      label={`Move ${namesOf(entries)}`}
      className="fb-move-dialog"
      focus='[role="tree"]'
      // While the move runs, the dialog stays: its answer (an error, say) is this dialog's to show.
      onCancel={busy ? ignore : onCancel}
    >
      <h2 className="fb-dialog-title">Move {namesOf(entries)} to…</h2>
      <div className="fb-move-picker">{children}</div>
      {error !== null && (
        <p className="fb-dialog-error" role="alert">
          {error}
        </p>
      )}
      <div className="fb-dialog-buttons">
        <span className="fb-move-target">
          into <code>{target === "" ? "/" : `${target}/`}</code>
        </span>
        <button type="button" disabled={busy} onClick={onCancel}>
          Cancel
        </button>
        <button type="button" className="fb-primary" disabled={busy} onClick={onMove}>
          Move here
        </button>
      </div>
    </Modal>
  );
}
