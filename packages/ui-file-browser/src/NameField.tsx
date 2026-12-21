/**
 * The inline field a new entry is named in, and an entry is renamed in: Enter commits, Escape
 * cancels, and leaving the field commits what was typed (or cancels, when there is nothing to
 * commit). It opens with the stem selected, so typing replaces the name and keeps the type
 * extension.
 *
 * A new entry commits its starting name as it is (a template's `new.prompt.md`); a rename that
 * changes nothing is a cancel. After a refusal the field stays open to be corrected, and leaving it
 * without changing the refused name cancels rather than asking again.
 */
import { type JSX, useEffect, useRef, useState } from "react";
import { splitName } from "./paths.ts";

export function NameField({
  label,
  initial,
  isNew,
  error,
  onSubmit,
  onCancel,
}: {
  readonly label: string;
  readonly initial: string;
  /** A new entry, whose starting name is a name to accept; otherwise a rename. */
  readonly isNew: boolean;
  /** Why the last commit was refused; the field stays open to be corrected. */
  readonly error: string | null;
  readonly onSubmit: (name: string) => void;
  readonly onCancel: () => void;
}): JSX.Element {
  const [value, setValue] = useState(initial);
  const input = useRef<HTMLInputElement>(null);
  /** The name last committed: Enter has ended the field (until a refusal reopens it), and a blur
   * with this name still in it has nothing new to commit. */
  const committed = useRef<string | null>(null);
  /** Set by Escape: the blur that follows does nothing more. */
  const cancelled = useRef(false);

  useEffect(() => {
    const element = input.current;
    if (element === null) return;
    element.focus();
    element.setSelectionRange(0, splitName(initial)[0].length);
  }, [initial]);

  const commit = (): void => {
    if (value.trim() === "" || (!isNew && value === initial)) {
      onCancel();
      return;
    }
    // This very name is on its way: a second Enter waits for its answer rather than sending it again.
    if (committed.current === value && error === null) return;
    committed.current = value;
    onSubmit(value);
  };

  return (
    <span className="fb-name-field">
      <input
        ref={input}
        aria-label={label}
        aria-invalid={error !== null}
        value={value}
        spellCheck={false}
        onChange={(event) => setValue(event.target.value)}
        // The input's own menu (paste, say), not the tree's.
        onContextMenu={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.key === "Enter") {
            event.preventDefault();
            commit();
          } else if (event.key === "Escape") {
            event.preventDefault();
            cancelled.current = true;
            onCancel();
          }
        }}
        onBlur={() => {
          if (cancelled.current) return;
          if (committed.current === value) {
            // Committed already: either it is on its way, or it was refused and left as it was.
            if (error !== null) onCancel();
            return;
          }
          commit();
        }}
      />
      {error !== null && (
        <span className="fb-name-error" role="alert">
          {error}
        </span>
      )}
    </span>
  );
}
