/**
 * Whose pane this is, as its environment says: a change's, or a project's. Switch exhaustively on the result, so that a
 * new role is a compile error wherever it is not handled.
 *
 * A project's pane names no change, and wins over one when both are set; an empty value counts as unset. A project is
 * named by its workspace and its id together: one without the other names none.
 */

/** The variable naming a change agent's change. */
const CHANGE_ID_VARIABLE = "CORVI_CHANGE_ID";

/** The variables naming the project whose agent runs in the pane: its workspace, and its id there. */
const PROJECT_WORKSPACE_VARIABLE = "CORVI_PROJECT_WORKSPACE";
const PROJECT_ID_VARIABLE = "CORVI_PROJECT_ID";

/** What a Corvi pane is for. */
export type PaneRole =
  | { readonly role: "change"; readonly changeId: string }
  | { readonly role: "project"; readonly workspace: string; readonly project: string };

const set = (value: string | undefined): value is string => value !== undefined && value !== "";

/** The pane's role, or undefined outside a Corvi pane. */
export const paneRoleOf = (env: Readonly<Record<string, string | undefined>>): PaneRole | undefined => {
  const workspace = env[PROJECT_WORKSPACE_VARIABLE];
  const project = env[PROJECT_ID_VARIABLE];
  if (set(workspace) && set(project)) return { role: "project", workspace, project };
  const changeId = env[CHANGE_ID_VARIABLE];
  if (set(changeId)) return { role: "change", changeId };
  return undefined;
};
