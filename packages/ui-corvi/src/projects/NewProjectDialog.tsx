/** The new-project dialog: what it is called, and the repositories it is about. */
import { type FormEvent, type JSX, useEffect, useRef, useState } from "react";
import type { ProjectDetailDto } from "@corvi/contracts/projects";

import type { Selection } from "../app-root/api.ts";
import { useConfirmShortcut } from "../app-root/keyboard/confirmShortcut.ts";
import { useWorkspaceClient } from "../app-root/sources/sources.ts";
import { useDialog } from "../app-root/ui/useDialog.ts";
import { useRecentRepositories } from "../workspace/client/RecentRepositories.tsx";
import { ReposField } from "../workspace/client/ReposField.tsx";
import { addRepository, removeRepository } from "../workspace/client/selections.ts";

/** Mounted while it is open: every opening starts afresh. Escape and Cancel close it unsaved. */
export function NewProjectDialog({
  workspace,
  repositories = [],
  onCreated,
  onClose,
}: {
  /** The workspace id on the server that hosts it. */
  readonly workspace?: string;
  /** The repositories it starts with, by their paths. */
  readonly repositories?: readonly string[];
  readonly onCreated: (project: ProjectDetailDto) => void;
  readonly onClose: () => void;
}): JSX.Element {
  const client = useWorkspaceClient();
  const recent = useRecentRepositories(workspace, client);
  const titleRef = useRef<HTMLInputElement>(null);
  const ref = useDialog(true, titleRef);
  const [opener] = useState(() =>
    document.activeElement instanceof HTMLElement ? document.activeElement : null,
  );
  useEffect(
    () => () => {
      if (opener !== null && opener.isConnected) opener.focus({ preventScroll: true });
    },
    [opener],
  );
  const [title, setTitle] = useState("");
  const [repos, setRepos] = useState<Selection[]>(() =>
    repositories.reduce<Selection[]>((all, path) => addRepository(all, path), []),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const create = (): void => {
    if (title.trim() === "" || busy) return;
    setBusy(true);
    setError(null);
    client.projects
      .create(
        { title: title.trim(), repositories: repos.map(({ path }) => path) },
        workspace === undefined ? undefined : { workspace },
      )
      .then(onCreated)
      .catch((cause: Error) => {
        setError(cause.message);
        setBusy(false);
      });
  };
  useConfirmShortcut(ref, true, create);

  return (
    <dialog ref={ref} className="new-project" aria-label="New project" onClose={onClose}>
      <h3>New project</h3>
      <p className="hint">
        A place in this workspace that stays: its own files with their history, terminals for shells and
        agents, and the changes made in it.
      </p>
      {error && <div className="error-banner">{error}</div>}
      <form
        className="form"
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          create();
        }}
      >
        <label>
          Title
          <input
            ref={titleRef}
            value={title}
            placeholder="what it is called"
            onChange={(event) => setTitle(event.target.value)}
          />
        </label>
        <ReposField
          {...(workspace === undefined ? {} : { workspace })}
          client={client}
          repos={repos}
          recent={recent}
          listOnly
          onAdd={(path) => setRepos((now) => addRepository(now, path))}
          onRemove={(path) => setRepos((now) => removeRepository(now, path))}
        />
      </form>
      <div className="dialog-actions">
        <button type="button" onClick={onClose}>
          Cancel
        </button>
        <button type="button" className="primary" disabled={title.trim() === "" || busy} onClick={create}>
          {busy ? "Creating…" : "Create project"}
          <kbd className="key-hint" aria-hidden="true">
            Ctrl+Enter
          </kbd>
        </button>
      </div>
    </dialog>
  );
}
