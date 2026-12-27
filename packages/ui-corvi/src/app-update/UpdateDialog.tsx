import { type JSX, useEffect, useRef, useState } from "react";

import { StepPlan } from "../app-root/ui/StepPlan.tsx";
import type { AppUpdateStatus, AppWorktree } from "./model.ts";
import { PhoneInstall } from "./PhoneInstall.tsx";

const worktreeLabel = (wt: AppWorktree): string => {
  const name = wt.branch ?? (wt.head ? `detached (${wt.head.slice(0, 7)})` : "detached HEAD");
  const tags: string[] = [];
  if (wt.main) tags.push("main checkout");
  if (wt.current) tags.push("current");
  return tags.length > 0 ? `${name} (${tags.join(", ")})` : name;
};

/**
 * The update dialog: what is new, the button that takes it — or the reason in its place — and a
 * worktree switcher so the installed app can be rebuilt and installed from any worktree or the
 * main checkout. While an update or install runs it shows the shared step plan read from the
 * journal, so a reload or a dialog reopened later lands on the same truth; when one finishes,
 * "Restart now" is the last thing it offers, because the running app is the old code until then.
 */
export function UpdateDialog({
  status,
  busy,
  checking,
  error,
  canRestart,
  onClose,
  onCheck,
  onStart,
  onInstallWorktree,
  onRestart,
}: {
  status: AppUpdateStatus | null;
  /** The update or install is running: no answer can be taken while it decides. */
  busy: boolean;
  checking: boolean;
  /** The last action's own failure, when it never reached the journal. */
  error: string | null;
  canRestart: boolean;
  onClose: () => void;
  onCheck: () => void;
  onStart: () => void;
  onInstallWorktree: (path: string, extensions: boolean) => void;
  onRestart: () => void;
}): JSX.Element {
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  const worktrees = status?.worktrees ?? [];
  const installedExtensions = status?.installedExtensions ?? [];
  const currentWorktree = worktrees.find((wt) => wt.current);
  const [selectedPath, setSelectedPath] = useState<string>(
    () => currentWorktree?.path ?? worktrees[0]?.path ?? "",
  );
  const [withExtensions, setWithExtensions] = useState(true);

  useEffect(() => {
    if (worktrees.length === 0) return;
    if (!worktrees.some((wt) => wt.path === selectedPath)) {
      setSelectedPath(currentWorktree?.path ?? worktrees[0]?.path ?? "");
    }
  }, [worktrees, currentWorktree, selectedPath]);

  const selectedWorktree = worktrees.find((wt) => wt.path === selectedPath) ?? worktrees[0];

  const eligible = status?.eligible === true;
  const progress = status?.progress ?? null;
  const behind = status?.behind ?? 0;
  const running = busy || (progress !== null && progress.finishedAt === undefined);
  const failed = progress?.error !== undefined;
  const updated = !running && status?.restartPending === true;
  // Only a step Corvi works without can fail in a run that finished.
  const withoutAndroid = updated && progress?.steps.some((step) => step.state === "failed") === true;
  const done = progress === null ? 0 : progress.steps.filter((s) => s.state === "done").length;

  const title = updated
    ? "Updated"
    : running
      ? status?.installingWorktree
        ? "Installing Corvi"
        : "Updating Corvi"
      : failed
        ? "The update stopped"
        : !eligible
          ? currentWorktree?.branch
            ? `Running from ${currentWorktree.branch}`
            : "Install from worktree"
          : behind > 0
            ? `Update available — ${behind} commit${behind === 1 ? "" : "s"} behind`
            : "Corvi is up to date";

  const handleRetry = (): void => {
    if (status?.installingWorktree) {
      onInstallWorktree(status.installingWorktree, status.installingExtensions ?? false);
    } else {
      onStart();
    }
  };

  return (
    <dialog
      ref={ref}
      onCancel={(e) => {
        // Escape is Close — except while the update runs, when closing the dialog is still
        // allowed (the run continues) but the question is not the update's to cancel.
        e.preventDefault();
        onClose();
      }}
    >
      <h3>{title}</h3>

      {!eligible && !running && !updated && status?.reason && (
        <p className="hint">Auto-update is unavailable: {status.reason}.</p>
      )}

      {eligible && behind > 0 && status && (
        <ul className="commits">
          {status.commits.map((commit) => (
            <li key={commit.sha}>
              {commit.url ? (
                <a href={commit.url} target="_blank" rel="noreferrer">
                  {commit.subject}
                </a>
              ) : (
                <span>{commit.subject}</span>
              )}
              <span className="sha">{commit.sha.slice(0, 7)}</span>
            </li>
          ))}
        </ul>
      )}
      {eligible && behind > 0 && status?.compareUrl && (
        <p className="hint">
          <a href={status.compareUrl} target="_blank" rel="noreferrer">
            compare on GitHub
          </a>
        </p>
      )}

      {progress !== null && (
        <>
          <StepPlan steps={progress.steps} />
          <p className="hint">
            {progress.error
              ? `stopped: ${progress.error}`
              : progress.finishedAt
                ? `updated ${progress.finishedAt.slice(0, 16).replace("T", " ")}`
                : `${done} of ${progress.steps.length}`}
          </p>
        </>
      )}
      {failed && !running && (
        <p className="hint">Everything before this step is done; running it again picks up what is left.</p>
      )}

      {updated && (
        <p className="hint">
          The new version is ready. Restart Corvi to use it
          {canRestart ? "." : ", or close and reopen the app."}
        </p>
      )}
      {withoutAndroid && (
        <p className="hint">
          The Android app could not be built, so your phone keeps the version it has. The rest is updated.
        </p>
      )}
      {eligible && !running && !updated && behind > 0 && status?.refusal && (
        <p className="hint">{status.refusal}</p>
      )}
      {error && <p className="hint error">{error}</p>}

      {!running && !updated && worktrees.length > 0 && selectedWorktree && (
        <div className="update-worktree">
          <label htmlFor="update-worktree-select">Install from worktree</label>
          <div className="update-worktree-row">
            <select
              id="update-worktree-select"
              value={selectedWorktree.path}
              onChange={(e) => setSelectedPath(e.target.value)}
              disabled={busy}
            >
              {worktrees.map((wt) => (
                <option key={wt.path} value={wt.path}>
                  {worktreeLabel(wt)}
                </option>
              ))}
            </select>
            <button
              type="button"
              className={selectedWorktree.current ? undefined : "primary"}
              onClick={() =>
                onInstallWorktree(selectedWorktree.path, installedExtensions.length > 0 && withExtensions)
              }
              disabled={busy}
            >
              {selectedWorktree.current ? "Reinstall" : "Install"}
            </button>
          </div>
          <p className="hint update-worktree-path">{selectedWorktree.path}</p>
          {installedExtensions.length > 0 && (
            <label className="ack">
              <input
                type="checkbox"
                checked={withExtensions}
                onChange={(e) => setWithExtensions(e.target.checked)}
                disabled={busy}
              />
              Also update installed extensions ({installedExtensions.join(", ")})
            </label>
          )}
        </div>
      )}

      {!running && !updated && <PhoneInstall />}

      <div className="dialog-actions">
        <button type="button" onClick={onClose}>
          Close
        </button>
        {eligible && !running && !updated && behind > 0 && !status?.refusal && (
          <button type="button" className="primary" onClick={onStart} disabled={busy}>
            {busy ? "Updating…" : "Update now"}
          </button>
        )}
        {eligible && !running && !updated && behind === 0 && (
          <button type="button" className="primary" onClick={onCheck} disabled={checking}>
            {checking ? "Checking…" : "Check again"}
          </button>
        )}
        {failed && !running && (
          <button type="button" className="primary" onClick={handleRetry} disabled={busy}>
            {busy ? (status?.installingWorktree ? "Installing…" : "Updating…") : "Try again"}
          </button>
        )}
        {updated && canRestart && (
          <button type="button" className="primary" onClick={onRestart}>
            Restart now
          </button>
        )}
      </div>
    </dialog>
  );
}
