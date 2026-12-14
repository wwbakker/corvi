/**
 * The question before files or folders of the Files tab are deleted: what goes, and what of it
 * cannot be brought back, as the server sees it now. There is no trash, so the answer holds only
 * for what was shown: each delete names the revision of the assessment shown, and when the server
 * says that changed, nothing of it was deleted and the question is asked again.
 *
 * The dialog asks; `onConfirm` deletes (the viewer's Delete…) or hands the revisions to the
 * browser's own delete (the tree's).
 */
import { type JSX, useEffect, useRef, useState } from "react";
import { ClientError } from "@corvi/client";
import type { DeletionAssessment, FileRootRef, LostPath } from "@corvi/contracts/files";
import type { FileApi } from "../../file-browser/serverProvider.ts";

const REASONS: Readonly<Record<LostPath["reason"], string | undefined>> = {
  modified: "unstaged edits",
  untracked: "untracked",
  ignored: "ignored by git",
  // Said once for all of them: nothing in the change folder is in git.
  "not-in-git": undefined,
};

/** What the question says above the list of what is lost, for one entry. */
export const deletionSummary = (
  { kind, files, lost, lostCount }: DeletionAssessment,
  inCheckout: boolean,
): string => {
  const what =
    kind === "file"
      ? ""
      : files === 0
        ? "The folder is empty. "
        : `The folder and the ${files === 1 ? "file" : `${files} files`} in it are deleted. `;
  if (lostCount === 0) return files === 0 ? what.trim() : `${what}Git has it all, so it can be restored.`;
  if (!inCheckout) return `${what}The change folder is not in git: this cannot be undone.`;
  if (kind === "file") {
    const reason = lost[0]?.reason;
    return reason === "modified"
      ? "It has unstaged edits, which git cannot bring back."
      : `It is ${reason === "ignored" ? "ignored by git" : "untracked"}: this cannot be undone.`;
  }
  return `${what}Git cannot bring these back:`;
};

/** What the question says for several entries at once. */
export const severalSummary = (assessments: readonly DeletionAssessment[], inCheckout: boolean): string => {
  const files = assessments.reduce((n, a) => n + a.files, 0);
  const lost = assessments.reduce((n, a) => n + a.lostCount, 0);
  const what = `${assessments.length} entries and the ${files === 1 ? "file" : `${files} files`} in them are deleted. `;
  if (lost === 0) return `${what}Git has it all, so it can be restored.`;
  if (!inCheckout) return `${what}The change folder is not in git: this cannot be undone.`;
  return `${what}Git cannot bring these back:`;
};

export function DeleteDialog({
  api,
  root,
  files,
  onClose,
  onConfirm,
}: {
  api: FileApi;
  root: FileRootRef;
  /** The files or folders, relative to the root. */
  files: readonly string[];
  /** Closed without deleting, or after `onConfirm` is done. */
  onClose: () => void;
  /** Yes, with what was shown. A 409 from it (something changed since) asks again; any other
   * failure is shown. */
  onConfirm: (assessments: readonly DeletionAssessment[]) => Promise<void>;
}): JSX.Element {
  const ref = useRef<HTMLDialogElement>(null);
  const [assessments, setAssessments] = useState<readonly DeletionAssessment[] | null>(null);
  // Moves to ask the server again, after it said the last answer no longer holds.
  const [round, setRound] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const key = files.join("\n");

  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  useEffect(() => {
    let alive = true;
    setAssessments(null);
    Promise.all(files.map((file) => api.assess(root, file)))
      .then((next) => alive && setAssessments(next))
      .catch((e: Error) => alive && setError(e.message));
    return () => {
      alive = false;
    };
  }, [api, root, key, round]);

  // An answer that lands after the dialog is gone must not move the pane.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const confirm = (shown: readonly DeletionAssessment[]): void => {
    setBusy(true);
    setError(null);
    onConfirm(shown)
      .then(() => mounted.current && ref.current?.close())
      .catch((e: Error) => {
        if (!mounted.current) return;
        setError(e.message);
        setBusy(false);
        if (e instanceof ClientError && e.status === 409) setRound((n) => n + 1);
      });
  };

  const inCheckout = root._tag === "checkout";
  const one = assessments?.length === 1 ? assessments[0] : undefined;
  // One file's reason is in the sentence; a folder's files, and several entries', are named.
  const listed = one?.kind === "file" ? [] : (assessments ?? []).flatMap((a) => a.lost);
  const unnamed =
    one?.kind === "file" ? 0 : (assessments ?? []).reduce((n, a) => n + a.lostCount - a.lost.length, 0);
  const lostCount = (assessments ?? []).reduce((n, a) => n + a.lostCount, 0);
  return (
    <dialog
      ref={ref}
      className="delete-path"
      // Escape does not leave a delete that is on its way: its answer is what the tree follows.
      onCancel={(event) => {
        if (busy) event.preventDefault();
      }}
      onClose={onClose}
    >
      <h3>Delete {files.length === 1 ? files[0] : `${files.length} entries`}?</h3>
      {error && <div className="error-banner">{error}</div>}
      {assessments ? (
        <p>{one ? deletionSummary(one, inCheckout) : severalSummary(assessments, inCheckout)}</p>
      ) : (
        error === null && <p className="hint">looking at what would be lost…</p>
      )}
      {listed.length > 0 && (
        <ul className="lost-paths">
          {listed.map(({ path, reason }) => (
            <li key={path}>
              <span className="lost-path">{path}</span>
              {REASONS[reason] && <span className="hint">{REASONS[reason]}</span>}
            </li>
          ))}
          {unnamed > 0 && <li className="hint">and {unnamed} more</li>}
        </ul>
      )}
      <div className="dialog-actions">
        <button type="button" autoFocus disabled={busy} onClick={() => ref.current?.close()}>
          Cancel
        </button>
        <button
          type="button"
          className="danger"
          disabled={busy || assessments === null}
          onClick={() => assessments && confirm(assessments)}
        >
          {busy ? "Deleting…" : lostCount > 0 ? "Delete for good" : "Delete"}
        </button>
      </div>
    </dialog>
  );
}
