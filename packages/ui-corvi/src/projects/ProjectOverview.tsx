/** A project's Overview: what it is about (its `PROJECT.md`, typed in or read), its repositories, how
 * its files stand in their history, and the changes made in it. */
import { type JSX, useMemo, useRef, useState } from "react";
import { ClientError } from "@corvi/client";
import type { FileRootRef } from "@corvi/contracts/files";
import { PROJECT_FILE, type ProjectDetailDto, type ProjectHistoryDto } from "@corvi/contracts/projects";

import type { Change, Selection } from "../app-root/api.ts";
import { useLeaderGroup } from "../app-root/keyboard/leader.tsx";
import { documentKey } from "../app-root/remember.ts";
import { changeKey, useChangeClient, useSource } from "../app-root/sources/sources.ts";
import { stateClass } from "../app-root/stateClass.ts";
import { ago } from "../domain/time.ts";
import { MarkdownDocument, MarkdownModeSwitch, useMarkdownMode } from "../editor/client/MarkdownDocument.tsx";
import { useSavedText } from "../editor/client/useSavedText.ts";
import { useRecentRepositories } from "../workspace/client/RecentRepositories.tsx";
import { ReposField } from "../workspace/client/ReposField.tsx";
import { ArchiveDialog } from "./ArchiveDialog.tsx";
import { openChanges, windowsKeyOf } from "./model.ts";
import type { ProjectEdit } from "./useProject.ts";

/** "last commit: Update notes.md, 3 minutes ago", and what is not in it yet. */
const historyText = ({ latest, uncommitted }: ProjectHistoryDto): string =>
  [
    latest === undefined ? "Nothing committed yet" : `Last commit: ${latest.subject}, ${ago(latest.at)}`,
    ...(uncommitted === 0
      ? []
      : [`${uncommitted === 1 ? "1 file" : `${uncommitted} files`} to commit once they are quiet`]),
  ].join(" · ");

const picked = (path: string): Selection => ({ path, location: "original", branch: { kind: "current" } });

export function ProjectOverview({
  project,
  generation,
  blocked,
  changes,
  onUpdate,
  onNewChange,
  onOpenChange,
}: {
  readonly project: ProjectDetailDto;
  /** The source's target generation: what was read of another target is not shown for this one. */
  readonly generation: string;
  /** Its server cannot be reached: it is read, not changed. */
  readonly blocked: boolean;
  /** The project's changes, finished ones included. */
  readonly changes: readonly Change[];
  readonly onUpdate: (edit: ProjectEdit) => Promise<ProjectDetailDto>;
  readonly onNewChange: () => void;
  readonly onOpenChange: (change: Change) => void;
}): JSX.Element {
  const client = useChangeClient();
  const source = useSource();
  const { workspace, id } = project;
  const files = useMemo(() => client.files.within(workspace), [client, workspace]);
  const root: FileRootRef = { _tag: "project", workspace, project: id };
  const owner = changeKey(source, windowsKeyOf({ source, workspace }, id));
  const locked = blocked || project.archived;
  const { text, change, saved, flush, refresh, stale, reload, keepMine } = useSavedText({
    key: `${owner}@${generation}:about`,
    canSave: !locked,
    load: () =>
      files.read(root, PROJECT_FILE).then((content) => {
        if (content._tag !== "Text") throw new Error(`${PROJECT_FILE} is not a text file`);
        return { text: content.text, revision: content.revision };
      }),
    save: (value, baseRevision) =>
      files.save(root, PROJECT_FILE, value, baseRevision).catch((cause: unknown) => {
        // Changed on disk since it was read: nothing was written, and the banner asks.
        if (cause instanceof ClientError && cause.status === 409) return "conflict" as const;
        throw cause;
      }),
  });
  const mode = useMarkdownMode(flush);
  const recent = useRecentRepositories(workspace, client);
  const [error, setError] = useState<string | null>(null);
  const [archiving, setArchiving] = useState(false);

  /** An edit of the record, which is in the file on screen: what was typed there is saved first, and
   * the file is read again after. */
  const edit = async (make: ProjectEdit): Promise<void> => {
    setError(null);
    await flush();
    await onUpdate(make).then(refresh, (cause: Error) => setError(cause.message));
  };

  const reposRef = useRef<HTMLDivElement>(null);
  const newChangeRef = useRef<HTMLButtonElement>(null);
  const archiveRef = useRef<HTMLButtonElement>(null);
  const changesRef = useRef<HTMLUListElement>(null);
  // The letters the page's own row leaves free.
  useLeaderGroup("project-overview", "hjkl", () => [
    { kind: "target", element: reposRef.current?.querySelector<HTMLElement>("[data-leader-edit]") ?? null },
    { kind: "target", element: newChangeRef.current },
    { kind: "target", element: archiveRef.current },
    {
      kind: "selector",
      align: "start",
      items: () =>
        [...(changesRef.current?.querySelectorAll<HTMLElement>("button") ?? [])].map((element) => ({
          element,
        })),
      outline: () => changesRef.current,
    },
  ]);

  return (
    <section className="project-overview">
      <div className="project-facts">
        {error && <div className="error-banner">{error}</div>}
        {project.problem !== undefined && (
          <div className="error-banner">
            {PROJECT_FILE} could not be read as the project's record: {project.problem}
          </div>
        )}
        <div className="project-actions">
          <button
            ref={newChangeRef}
            className="create"
            disabled={locked}
            title={project.archived ? "the project is archived" : "start an idea in this project"}
            onClick={onNewChange}
          >
            New change
          </button>
          <button
            ref={archiveRef}
            disabled={blocked}
            onClick={() => (project.archived ? void edit(() => ({ archived: false })) : setArchiving(true))}
          >
            {project.archived ? "Take out of the archive" : "Archive…"}
          </button>
        </div>
        <fieldset ref={(element) => void (reposRef.current = element as never)} disabled={locked}>
          <ReposField
            workspace={workspace}
            client={client}
            repos={project.repositories.map(picked)}
            recent={locked ? [] : recent}
            listOnly
            onAdd={(path) =>
              void edit(({ repositories }) => ({ repositories: [...new Set([...repositories, path])] }))
            }
            onRemove={(path) =>
              void edit(({ repositories }) => ({ repositories: repositories.filter((one) => one !== path) }))
            }
          />
        </fieldset>
        <div className="field">
          <span className="label">Changes</span>
          {changes.length === 0 ? (
            <span className="hint">No change belongs to this project yet.</span>
          ) : (
            <ul className="project-changes" ref={changesRef}>
              {changes.map((one) => (
                <li key={one.id}>
                  <button type="button" title={one.branch} onClick={() => onOpenChange(one)}>
                    <span className="project-change-title">{one.title ?? one.branch}</span>
                    <span className={`project-change-state ${stateClass(one.state)}`}>
                      {one.state ?? "Completed"}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
        <p className="hint project-history" title={project.path}>
          {historyText(project.history)}
          {project.history.problem !== undefined && (
            <span className="project-problem"> · not committed: {project.history.problem}</span>
          )}
        </p>
      </div>
      <div className="project-about">
        <div className="plan-toolbar">
          <span className="hint">{PROJECT_FILE}</span>
          <span className="spacer" />
          <span className="summary">{project.archived ? "archived" : saved ? "" : "unsaved"}</span>
          <MarkdownModeSwitch {...mode} />
        </div>
        {stale && (
          <div className="stale-banner">
            <span>{PROJECT_FILE} changed on disk.</span>
            <button type="button" title="drop these edits and load the file" onClick={reload}>
              Reload
            </button>
            <button type="button" title="overwrite the file with what is here" onClick={keepMine}>
              Keep mine
            </button>
          </div>
        )}
        <MarkdownDocument
          {...mode}
          value={text}
          readOnly={locked}
          remember={documentKey(`project@${generation}`, owner)}
          placeholder="What this project is about. Its agents, and those of its changes, are told to read it."
          onChange={change}
          onBlur={flush}
        />
      </div>
      {archiving && (
        <ArchiveDialog
          title={project.title}
          open={openChanges(changes).length}
          onArchive={() => {
            setArchiving(false);
            void edit(() => ({ archived: true }));
          }}
          onClose={() => setArchiving(false)}
        />
      )}
    </section>
  );
}
