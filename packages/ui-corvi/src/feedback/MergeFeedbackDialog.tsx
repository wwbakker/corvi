/**
 * The merge dialog: pick the entries that report the same thing as the one open in the detail
 * panel, and merge them into it. That entry stays and takes in their details, tags, repositories,
 * images and comments; they become done and point at it. Opened from the detail's "Merge into
 * this…".
 */
import { type JSX, useEffect, useMemo, useRef, useState } from "react";
import type { FeedbackEntryDto, FeedbackMergeResultDto } from "@corvi/contracts/feedback";
import { useConfirmShortcut } from "../app-root/keyboard/confirmShortcut.ts";
import { useWorkspaceClient } from "../app-root/sources/sources.ts";
import { useDialog } from "../app-root/ui/useDialog.ts";
import { canMerge, matchesSearch } from "./model.ts";

export type MergeFeedbackDialogProps = {
  /** The entry the others are merged into. */
  readonly target: FeedbackEntryDto;
  /** Every entry of the workspace; the dialog offers the ones that can be merged. */
  readonly entries: readonly FeedbackEntryDto[];
  readonly workspace?: string;
  readonly onMerged: (result: FeedbackMergeResultDto) => void;
  readonly onClose: () => void;
};

/** Mounted while it is open: every opening starts with nothing picked. */
export function MergeFeedbackDialog({
  target,
  entries,
  workspace,
  onMerged,
  onClose,
}: MergeFeedbackDialogProps): JSX.Element {
  const client = useWorkspaceClient();
  const searchRef = useRef<HTMLInputElement>(null);
  const [opener] = useState(() =>
    document.activeElement instanceof HTMLElement ? document.activeElement : null,
  );
  const ref = useDialog(true, searchRef);
  useEffect(
    () => () => {
      if (opener !== null && opener.isConnected) opener.focus({ preventScroll: true });
    },
    [opener],
  );

  const [search, setSearch] = useState("");
  // In the order picked: the order the target takes them in.
  const [picked, setPicked] = useState<readonly string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Open entries unless a search looks further: a duplicate is most often still open.
  const candidates = useMemo(
    () =>
      entries.filter(
        (entry) =>
          entry.id !== target.id &&
          canMerge(entry) &&
          (search.trim() === "" ? entry.status === "open" : matchesSearch(entry, search)),
      ),
    [entries, target.id, search],
  );

  const toggle = (id: string): void =>
    setPicked((prev) => (prev.includes(id) ? prev.filter((one) => one !== id) : [...prev, id]));

  const merge = async (): Promise<void> => {
    if (picked.length === 0 || busy) return;
    setBusy(true);
    setError(null);
    try {
      const result = await client.feedback.merge(target.id, picked, workspace ? { workspace } : undefined);
      onMerged(result);
      onClose();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  useConfirmShortcut(ref, true, () => void merge());

  return (
    <dialog
      ref={ref}
      className="feedback-dialog feedback-merge-dialog"
      aria-label="Merge feedback"
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose();
      }}
    >
      <h3>Merge into {target.id}</h3>
      <p className="hint">
        <b>{target.description}</b> stays, and takes in the details, tags, repositories, images and comments
        of the entries you pick. They are marked done and point to it.
      </p>
      {error && <div className="error-banner">{error}</div>}
      <input
        ref={searchRef}
        type="search"
        aria-label="Search entries to merge"
        placeholder="Search all entries (open ones are listed)"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
      />
      {candidates.length === 0 ? (
        <p className="hint feedback-empty">
          {search.trim() === "" ? "No other open entries to merge." : "No entries match."}
        </p>
      ) : (
        <ul className="feedback-merge-list" aria-label="Entries to merge">
          {candidates.map((entry) => (
            <li key={entry.id}>
              <label>
                <input
                  type="checkbox"
                  checked={picked.includes(entry.id)}
                  onChange={() => toggle(entry.id)}
                />
                <span className={`tag feedback-kind-${entry.kind}`}>{entry.kind}</span>
                <span className="feedback-row-desc">{entry.description}</span>
                {entry.status !== "open" && <span className="tag">{entry.status}</span>}
                <span className="feedback-merge-id">{entry.id}</span>
              </label>
            </li>
          ))}
        </ul>
      )}
      <div className="dialog-actions">
        <button type="button" onClick={onClose} disabled={busy}>
          Cancel
        </button>
        <button
          type="button"
          className="primary"
          disabled={busy || picked.length === 0}
          onClick={() => void merge()}
        >
          {busy ? "Merging…" : picked.length === 0 ? "Merge" : `Merge ${picked.length}`}
          <kbd className="key-hint" aria-hidden="true">
            Ctrl+Enter
          </kbd>
        </button>
      </div>
    </dialog>
  );
}
