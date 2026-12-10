/**
 * The file browser's question before it deletes a file or folder: what goes, and what of it cannot be
 * brought back, as the server sees it now. There is no trash, so the answer holds only for what was
 * shown: when the server says that changed, nothing was deleted and the question is asked again.
 */
import { type JSX, useEffect, useRef, useState } from "react";
import { Schema } from "effect";
import { ClientError } from "@corvi/client";
import {
  DeletionAssessmentSchema,
  type DeletionAssessment,
  type LostPath,
} from "@corvi/contracts/integrations/review";
import { useChangeWireClient } from "../../app-root/sources/sources.ts";
import { reviewUrl } from "./reviewUrl.ts";

const REASONS: Readonly<Record<LostPath["reason"], string | undefined>> = {
  modified: "unstaged edits",
  untracked: "untracked",
  ignored: "ignored by git",
  // Said once for all of them: nothing in the change folder is in git.
  "not-in-git": undefined,
};

/** What the question says above the list of what is lost. */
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

export function DeleteDialog({
  changeId,
  workspace,
  repo,
  file,
  onClose,
  onDeleted,
}: {
  changeId: string;
  workspace: string | undefined;
  /** The repository, as the change names it; undefined for the change's own folder. */
  repo: string | undefined;
  /** The file or folder, relative to its root. */
  file: string;
  onClose: () => void;
  /** It is gone. The dialog does not close itself then: whoever shows it takes it away. */
  onDeleted: () => void;
}): JSX.Element {
  const wire = useChangeWireClient();
  const ref = useRef<HTMLDialogElement>(null);
  const [assessment, setAssessment] = useState<DeletionAssessment | null>(null);
  // Moves to ask the server again, after it said the last answer no longer holds.
  const [round, setRound] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const query =
    `file=${encodeURIComponent(file)}` + (repo === undefined ? "" : `&path=${encodeURIComponent(repo)}`);

  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  useEffect(() => {
    let alive = true;
    setAssessment(null);
    wire
      .request(
        "GET",
        reviewUrl(`/ext/review/changes/${changeId}/file/deletion?${query}`, workspace),
        DeletionAssessmentSchema,
      )
      .then((next) => alive && setAssessment(next))
      .catch((e: Error) => alive && setError(e.message));
    return () => {
      alive = false;
    };
  }, [changeId, workspace, query, wire, round]);

  // An answer that lands after the dialog is gone must not move the pane.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const remove = ({ revision }: DeletionAssessment): void => {
    setBusy(true);
    setError(null);
    wire
      .request(
        "DELETE",
        reviewUrl(
          `/ext/review/changes/${changeId}/file?${query}&revision=${encodeURIComponent(revision)}`,
          workspace,
        ),
        Schema.Struct({}),
      )
      .then(() => mounted.current && onDeleted())
      .catch((e: Error) => {
        if (!mounted.current) return;
        setError(e.message);
        setBusy(false);
        if (e instanceof ClientError && e.status === 409) setRound((n) => n + 1);
      });
  };

  // One file's reason is in the sentence; a folder's files are named.
  const listed = assessment?.kind === "folder" ? assessment.lost : [];
  const unnamed = assessment?.kind === "folder" ? assessment.lostCount - listed.length : 0;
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
      <h3>Delete {file}?</h3>
      {error && <div className="error-banner">{error}</div>}
      {assessment ? (
        <p>{deletionSummary(assessment, repo !== undefined)}</p>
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
        <button type="button" autoFocus disabled={busy} onClick={onClose}>
          Cancel
        </button>
        <button
          type="button"
          className="danger"
          disabled={busy || assessment === null}
          onClick={() => assessment && remove(assessment)}
        >
          {busy ? "Deleting…" : assessment && assessment.lostCount > 0 ? "Delete for good" : "Delete"}
        </button>
      </div>
    </dialog>
  );
}
