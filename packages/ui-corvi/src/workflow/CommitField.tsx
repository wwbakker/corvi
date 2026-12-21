import { type JSX, useEffect, useState } from "react";

/** A text field that commits when it loses focus or on Enter, and follows its value when the graph
 * changes underneath. */
export function CommitField({
  value,
  onCommit,
  multiline = false,
  disabled = false,
  placeholder,
  label,
}: {
  value: string;
  onCommit: (next: string) => void;
  multiline?: boolean;
  disabled?: boolean;
  placeholder?: string;
  label: string;
}): JSX.Element {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const commit = (): void => {
    if (draft !== value) onCommit(draft);
  };
  return multiline ? (
    <textarea
      aria-label={label}
      value={draft}
      disabled={disabled}
      placeholder={placeholder}
      rows={20}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
    />
  ) : (
    <input
      aria-label={label}
      value={draft}
      disabled={disabled}
      placeholder={placeholder}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") commit();
        if (e.key === "Escape") setDraft(value);
      }}
    />
  );
}
