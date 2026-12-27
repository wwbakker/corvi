/**
 * The file browser's one path field, for New file, New folder and Rename: a path typed in place,
 * Enter to go, Escape to leave it, and git's refusal or the server's under it rather than in the
 * pane's banner. In a checkout, a rename can be asked for as `git mv`.
 */
import { type JSX, useState } from "react";

/** Where the caret goes on opening: after everything (a new path), or over the last name without
 * its extension (a rename, where that is what is usually changed). */
export const nameSelection = (path: string): { readonly start: number; readonly end: number } => {
  const trimmed = path.endsWith("/") ? path.slice(0, -1) : path;
  const start = trimmed.lastIndexOf("/") + 1;
  const dot = trimmed.lastIndexOf(".");
  return { start, end: dot > start ? dot : trimmed.length };
};

export function NameField({
  label,
  initial,
  action,
  selectName = false,
  offerGit = false,
  onSubmit,
  onCancel,
}: {
  /** What the field is, for assistive technology: "New file's path". */
  label: string;
  initial: string;
  /** The button's word: Create, Rename. */
  action: string;
  /** Select the last name of `initial` on opening, rather than putting the caret at its end. */
  selectName?: boolean;
  /** Offer "git mv": a checkout's rename, staged. */
  offerGit?: boolean;
  /** Do it; a rejection's message is shown under the field, which stays open to try again. */
  onSubmit: (value: string, git: boolean) => Promise<void>;
  onCancel: () => void;
}): JSX.Element {
  const [value, setValue] = useState(initial);
  const [git, setGit] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const usable = value.trim() !== "" && !value.endsWith("/");
  const submit = (): void => {
    if (!usable || busy) return;
    setBusy(true);
    setError(null);
    // On success the caller closes the field, which unmounts it.
    onSubmit(value.trim(), git).catch((e: Error) => {
      setError(e.message);
      setBusy(false);
    });
  };
  return (
    <div className="name-field">
      <input
        aria-label={label}
        spellCheck={false}
        autoComplete="off"
        disabled={busy}
        value={value}
        ref={(input) => {
          // Once, on opening.
          if (input === null || input.dataset.primed === "1") return;
          input.dataset.primed = "1";
          input.focus();
          const { start, end } = selectName
            ? nameSelection(initial)
            : { start: initial.length, end: initial.length };
          input.setSelectionRange(start, end);
        }}
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            submit();
          } else if (event.key === "Escape") {
            // The field's, not the dialog's or the page's.
            event.preventDefault();
            event.stopPropagation();
            onCancel();
          }
        }}
      />
      <button type="button" disabled={busy || !usable} onClick={submit}>
        {action}
      </button>
      <button type="button" disabled={busy} onClick={onCancel}>
        Cancel
      </button>
      {offerGit && (
        <label
          className="name-field-git"
          title="stage the rename, as git mv does; git refuses an untracked path"
        >
          <input
            type="checkbox"
            checked={git}
            disabled={busy}
            onChange={(event) => setGit(event.target.checked)}
          />
          git mv
        </label>
      )}
      {error && <p className="hint error">{error}</p>}
    </div>
  );
}
