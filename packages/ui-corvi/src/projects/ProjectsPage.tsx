/** The Projects page: the selected workspace's projects, where agents work or wait in them, and how
 * many of their changes are open. The archived ones are under the others. */
import { type JSX, useEffect, useRef, useState } from "react";
import type { OrchestratorOverviewDto } from "@corvi/contracts/orchestrator";
import type { ProjectDto } from "@corvi/contracts/projects";

import type { Change } from "../app-root/api.ts";
import { useLeaderGroup, type LeaderTarget } from "../app-root/keyboard/leader.tsx";
import { Activity } from "../app-root/SidebarParts.tsx";
import {
  changeKey,
  useSourceAvailability,
  useWorkspaceClient,
  useWorkspaceSource,
} from "../app-root/sources/sources.ts";
import type { Whose } from "../app-root/whose.ts";
import { PageChrome } from "../app-root/ui/PageChrome.tsx";
import type { TerminalWindow } from "../domain/terminal.ts";
import type { Workspace } from "../workspace/client/workspaces.ts";
import {
  byArchive,
  changesOfProject,
  openChanges,
  openChangesText,
  repositoryName,
  windowsKeyOf,
  workspaceHere,
} from "./model.ts";
import { NewProjectDialog } from "./NewProjectDialog.tsx";
import { useProjects } from "./useProjects.ts";

/** How often the orchestrators are read again while the page shows: their agents' states move with no
 * server event that says so. */
const REFRESH_MS = 5_000;

const itemsIn = (list: HTMLElement | null): readonly LeaderTarget[] =>
  [...(list?.querySelectorAll<HTMLElement>("button.project-row") ?? [])].map((element) => ({ element }));

export function ProjectsPage({
  workspace,
  workspaces,
  changes,
  windows,
  onOpen,
  onOpenWindow,
}: {
  /** The workspace id on the server that hosts it (for a remote workspace, its remote id). */
  readonly workspace?: string;
  readonly workspaces: readonly Workspace[];
  /** Every change this page knows, for each project's own. */
  readonly changes: readonly Change[];
  /** Every terminal window, by `changeKey`. */
  readonly windows: Readonly<Record<string, readonly TerminalWindow[]>>;
  /** Open a project, by its workspace's id on this page. */
  readonly onOpen: (workspace: string, id: string, page?: string) => void;
  readonly onOpenWindow: (source: string, whose: Whose, windowId: string) => void;
}): JSX.Element {
  const client = useWorkspaceClient();
  const source = useWorkspaceSource();
  const available = useSourceAvailability(source).status._tag === "available";
  const { projects, error } = useProjects({
    client,
    source,
    target: workspace === undefined ? {} : { workspace },
    wanted: available,
  });
  const [creating, setCreating] = useState(false);
  const [overview, setOverview] = useState<OrchestratorOverviewDto | null>(null);
  useEffect(() => {
    if (!available) return;
    let alive = true;
    const read = (): void =>
      void client.orchestrator.overview(workspace).then(
        (next) => alive && setOverview(next),
        () => {}, // a mark on the rows: the list stands without it
      );
    read();
    const timer = setInterval(read, REFRESH_MS);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [client, workspace, available]);

  const newRef = useRef<HTMLButtonElement>(null);
  const openList = useRef<HTMLUListElement>(null);
  const archivedList = useRef<HTMLUListElement>(null);
  useLeaderGroup("projects", "asd", () => [
    { kind: "target", element: newRef.current, align: "above" },
    {
      kind: "selector",
      align: "start",
      stay: true,
      items: () => itemsIn(openList.current),
      outline: () => openList.current,
    },
    {
      kind: "selector",
      align: "start",
      stay: true,
      items: () => itemsIn(archivedList.current),
      outline: () => archivedList.current,
    },
  ]);

  const { open, archived } = byArchive(projects ?? []);
  const row = (project: ProjectDto): JSX.Element => {
    const place = { source, workspace: project.workspace };
    const here = { workspace: workspaceHere(place), id: project.id };
    const key = windowsKeyOf(place, project.id);
    const orchestrator = overview?.projects.find((one) => one.project === project.id);
    const count = openChanges(changesOfProject(changes, here, workspaces)).length;
    return (
      <li key={project.id}>
        <button
          type="button"
          className="project-row"
          data-project={project.id}
          onClick={() => onOpen(here.workspace, project.id)}
        >
          <span className="project-row-top">
            <span className="project-row-title">{project.title}</span>
            <Activity
              windows={windows[changeKey(source, key)] ?? []}
              viewing={false}
              onOpen={(windowId) =>
                onOpenWindow(
                  source,
                  { role: "project", workspace: place.workspace, project: project.id },
                  windowId,
                )
              }
            />
            {orchestrator?.running === true && (
              <span
                className={`tag${orchestrator.agentStatus === undefined ? "" : ` feedback-orchestrated-${orchestrator.agentStatus}`}`}
              >
                agent{orchestrator.agentStatus === undefined ? "" : ` ${orchestrator.agentStatus}`}
              </span>
            )}
            {project.problem !== undefined && (
              <span className="tag project-problem" title={project.problem}>
                PROJECT.md has a problem
              </span>
            )}
          </span>
          <span className="project-row-second">
            <span>{openChangesText(count)}</span>
            <span className="project-row-repositories" title={project.repositories.join("\n")}>
              {project.repositories.length === 0
                ? "no repositories"
                : project.repositories.map(repositoryName).join(", ")}
            </span>
          </span>
        </button>
      </li>
    );
  };

  return (
    <div className="page projects-page">
      <PageChrome title="Projects">
        <span className="spacer" />
        <button ref={newRef} className="create" onClick={() => setCreating(true)}>
          New project
        </button>
      </PageChrome>
      {error && <div className="error-banner">{error}</div>}
      {projects === undefined && error === null && <p className="hint">loading…</p>}
      {projects !== undefined && open.length === 0 && (
        <p className="hint">
          No projects yet. A project is a place in this workspace that stays when its changes are done: its
          own files with their history, terminals, and an agent that picks up the feedback on its
          repositories.
        </p>
      )}
      <ul className="project-list" ref={openList}>
        {open.map(row)}
      </ul>
      {archived.length > 0 && (
        <>
          <h2 className="section">Archived projects</h2>
          <ul className="project-list" ref={archivedList}>
            {archived.map(row)}
          </ul>
        </>
      )}
      {creating && (
        <NewProjectDialog
          {...(workspace === undefined ? {} : { workspace })}
          onCreated={(created) => {
            setCreating(false);
            onOpen(workspaceHere({ source, workspace: created.workspace }), created.id);
          }}
          onClose={() => setCreating(false)}
        />
      )}
    </div>
  );
}
