/** Put a feedback entry's repositories in a project, so that project's orchestrator picks the entry up:
 * one that exists, which gets those it lacks, or a new one that starts with them. */
import { type JSX, useState } from "react";
import type { ProjectDto } from "@corvi/contracts/projects";

import { useConfirmShortcut } from "../app-root/keyboard/confirmShortcut.ts";
import { useWorkspaceClient, useWorkspaceSource } from "../app-root/sources/sources.ts";
import { useDialog } from "../app-root/ui/useDialog.ts";
import { NewProjectDialog } from "../projects/NewProjectDialog.tsx";
import { byArchive, repositoryName } from "../projects/model.ts";
import { editProject } from "../projects/useProject.ts";
import { useProjects } from "../projects/useProjects.ts";

const missingFrom = (
  project: Pick<ProjectDto, "repositories">,
  repositories: readonly string[],
): readonly string[] => repositories.filter((path) => !project.repositories.includes(path));

type CoverDialogProps = {
  /** The workspace id on the server that hosts it. */
  readonly workspace: string | undefined;
  /** The entry's repositories, by their paths. */
  readonly repositories: readonly string[];
  readonly onClose: () => void;
};

/** Mounted while it is open. */
export function CoverDialog(props: CoverDialogProps): JSX.Element {
  const [making, setMaking] = useState(false);
  const { workspace, repositories, onClose } = props;
  return making ? (
    <NewProjectDialog
      {...(workspace === undefined ? {} : { workspace })}
      repositories={repositories}
      onCreated={onClose}
      onClose={onClose}
    />
  ) : (
    <ChooseProject {...props} onNew={() => setMaking(true)} />
  );
}

function ChooseProject({
  workspace,
  repositories,
  onClose,
  onNew,
}: CoverDialogProps & { readonly onNew: () => void }): JSX.Element {
  const client = useWorkspaceClient();
  const source = useWorkspaceSource();
  const ref = useDialog(true);
  const { projects, error: unread } = useProjects({
    client,
    source,
    target: workspace === undefined ? {} : { workspace },
  });
  const [choice, setChoice] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { open } = byArchive(projects ?? []);
  const chosen = open.find((one) => one.id === choice);
  const adds = chosen === undefined ? [] : missingFrom(chosen, repositories);

  const add = (): void => {
    if (busy || chosen === undefined) return;
    setBusy(true);
    setError(null);
    editProject(client, { workspace, project: chosen.id }, (now) => ({
      repositories: [...now.repositories, ...missingFrom(now, repositories)],
    })).then(onClose, (cause: Error) => {
      setError(cause.message);
      setBusy(false);
    });
  };
  useConfirmShortcut(ref, true, add);

  return (
    <dialog ref={ref} aria-label="Add to a project" onClose={onClose}>
      <h3>Add to a project</h3>
      <p className="hint">
        A project's orchestrator picks up the entries whose repositories are all the project's.
      </p>
      {(error ?? unread) !== null && <div className="error-banner">{error ?? unread}</div>}
      {projects !== undefined && open.length === 0 ? (
        <p className="hint">This workspace has no projects yet.</p>
      ) : (
        <label>
          Project
          <select value={choice} disabled={busy} onChange={(event) => setChoice(event.target.value)}>
            <option value="">Choose a project…</option>
            {open.map((one) => (
              <option key={one.id} value={one.id}>
                {one.title}
              </option>
            ))}
          </select>
        </label>
      )}
      {adds.length > 0 && <p className="hint">It gets {adds.map(repositoryName).join(", ")}.</p>}
      <div className="dialog-actions">
        <button type="button" onClick={onClose}>
          Cancel
        </button>
        <button type="button" disabled={busy} onClick={onNew}>
          New project…
        </button>
        <button type="button" className="primary" disabled={busy || chosen === undefined} onClick={add}>
          {busy ? "Adding…" : "Add"}
          <kbd className="key-hint" aria-hidden="true">
            Ctrl+Enter
          </kbd>
        </button>
      </div>
    </dialog>
  );
}
