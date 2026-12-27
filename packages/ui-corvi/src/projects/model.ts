/** What the Projects pages work out without a screen: where a project is, its views, and which changes
 * are its own. */
import { projectWindowsKey, type ProjectDto } from "@corvi/contracts/projects";

import type { Page } from "../app-root/Sidebar.tsx";
import { NO_VIEW, type ViewNavItem } from "../change-page/client/changeTabs.ts";
import { isFinished, type Change } from "../domain/change.ts";
import { workspaceOf, type Workspace } from "../workspace/client/workspaces.ts";

/** The view a project opens on. */
export const PROJECT_HOME = "overview";

/** A project's views, in the strip's order. The files take the page, as a change's do. */
export const PROJECT_NAV: readonly ViewNavItem[] = [
  { id: PROJECT_HOME, title: "Overview", full: false },
  { id: "files", title: "Files", full: true },
  { id: "schedules", title: "Schedules", full: false },
  { id: "orchestrator", title: "Orchestrator", full: false },
];

/** The view a project's URL names: its overview for an id that is none of them. */
export const resolveProjectPage = (page: Page): string =>
  page === NO_VIEW || PROJECT_NAV.some((item) => item.id === page) ? page : PROJECT_HOME;

/** Where a project's requests go: the server (`""` is this one, else the remote workspace's id), and
 * the workspace's id there. */
export type ProjectPlace = { readonly source: string; readonly workspace: string };

export const placeOfWorkspace = ({ id, remote }: Workspace): ProjectPlace =>
  remote === undefined ? { source: "", workspace: id } : { source: id, workspace: remote.workspace ?? id };

/** The workspace's id on this page, which a project's URL carries. */
export const workspaceHere = ({ source, workspace }: ProjectPlace): string =>
  source === "" ? workspace : source;

/** The project's windows in the page's window lists, under their source. */
export const windowsKeyOf = (place: ProjectPlace, project: string): string =>
  projectWindowsKey(place.workspace, project);

/** A project as this page names it: its workspace here, and its id. */
export type ProjectHere = { readonly workspace: string; readonly id: string };

/** The changes that say they belong to the project. */
export const changesOfProject = (
  changes: readonly Change[],
  project: ProjectHere,
  workspaces: readonly Workspace[],
): readonly Change[] =>
  changes.filter(
    (change) => change.project === project.id && workspaceOf(change, workspaces) === project.workspace,
  );

export const openChanges = (changes: readonly Change[]): readonly Change[] =>
  changes.filter((change) => !isFinished(change));

/** "3 open changes", "no open changes". */
export const openChangesText = (count: number): string =>
  count === 0 ? "no open changes" : `${count} open change${count === 1 ? "" : "s"}`;

/** A repository as a row names it. */
export const repositoryName = (path: string): string => path.split("/").pop() ?? path;

/** The projects not archived, and the archived ones, each by title. */
export const byArchive = <P extends Pick<ProjectDto, "archived" | "title">>(
  projects: readonly P[],
): { readonly open: readonly P[]; readonly archived: readonly P[] } => {
  const sorted = [...projects].sort((a, b) => a.title.localeCompare(b.title));
  return { open: sorted.filter((one) => !one.archived), archived: sorted.filter((one) => one.archived) };
};
