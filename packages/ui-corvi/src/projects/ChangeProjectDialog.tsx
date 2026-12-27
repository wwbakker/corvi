/** Which project a change belongs to: put it in one, move it to another, or take it out. */
import { type JSX, useState } from "react";
import type { ProjectDto } from "@corvi/contracts/projects";

import { useConfirmShortcut } from "../app-root/keyboard/confirmShortcut.ts";
import { useDialog } from "../app-root/ui/useDialog.ts";
import { byArchive } from "./model.ts";

/** Mounted while it is open. */
export function ChangeProjectDialog({
  current,
  projects,
  onMove,
  onClose,
}: {
  /** The project it is in now. */
  readonly current: string | undefined;
  /** The projects of the change's workspace; undefined while they are read. */
  readonly projects: readonly ProjectDto[] | undefined;
  /** Move it (`null` takes it out); a refusal is said here. */
  readonly onMove: (project: string | null) => Promise<void>;
  readonly onClose: () => void;
}): JSX.Element {
  const ref = useDialog(true);
  const [choice, setChoice] = useState(current ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { open } = byArchive(projects ?? []);
  const move = (): void => {
    if (busy) return;
    if (choice === (current ?? "")) {
      onClose();
      return;
    }
    setBusy(true);
    onMove(choice === "" ? null : choice).then(onClose, (cause: Error) => {
      setError(cause.message);
      setBusy(false);
    });
  };
  useConfirmShortcut(ref, true, move);
  return (
    <dialog ref={ref} aria-label="The change's project" onClose={onClose}>
      <h3>Project</h3>
      <p className="hint">
        A change in a project is listed with it, and the agents it starts from now on are told where the
        project's files are.
      </p>
      {error && <div className="error-banner">{error}</div>}
      <label>
        Project
        <select value={choice} disabled={busy} onChange={(event) => setChoice(event.target.value)}>
          <option value="">No project</option>
          {/* The one it is in may be archived or gone: it stays the choice until another is made. */}
          {current !== undefined && !open.some((one) => one.id === current) && (
            <option value={current}>{projects?.find((one) => one.id === current)?.title ?? current}</option>
          )}
          {open.map((one) => (
            <option key={one.id} value={one.id}>
              {one.title}
            </option>
          ))}
        </select>
      </label>
      {projects !== undefined && open.length === 0 && (
        <p className="hint">This workspace has no projects: make one on the Projects page.</p>
      )}
      <div className="dialog-actions">
        <button type="button" onClick={onClose}>
          Cancel
        </button>
        <button type="button" className="primary" disabled={busy} onClick={move}>
          {busy ? "Moving…" : "OK"}
          <kbd className="key-hint" aria-hidden="true">
            Ctrl+Enter
          </kbd>
        </button>
      </div>
    </dialog>
  );
}
