/**
 * Whose pane this is, as its environment says: a change's, a project's feedback orchestrator's, or a
 * project's own. The server writes these variables into every pane it starts
 * (`paneRoleVariables`), and everything that runs inside one reads them back with `paneRoleOf`
 * rather than looking at `CORVI_CHANGE_ID` itself. Switch exhaustively on the result, so a new
 * role is a compile error wherever it is not handled.
 *
 * The orchestrator's pane and a project's name no change, and win over one when both are set, the
 * orchestrator's first; an empty value counts as unset. A project is named by its workspace and its id
 * together, in either role: one without the other names none.
 *
 * Canonical in `packages/contracts/src/paneRole.ts`. pi loads its extension outside Corvi's module
 * graph, so `integrations/pi/src/pane-role.ts` is a byte-for-byte copy, pinned equal by
 * `tests/integration/app/relayParity.test.ts`: change both in the same commit. No imports, so the
 * copy stands alone.
 */

/** The variable naming a change agent's change. */
const CHANGE_ID_VARIABLE = "CORVI_CHANGE_ID";

/** The variables naming the project whose feedback orchestrator runs in the pane: its workspace, and its
 * id there. */
const ORCHESTRATOR_WORKSPACE_VARIABLE = "CORVI_ORCHESTRATOR_WORKSPACE";
const ORCHESTRATOR_PROJECT_VARIABLE = "CORVI_ORCHESTRATOR_PROJECT";

/** The variables naming the project whose agent runs in the pane: its workspace, and its id there. */
const PROJECT_WORKSPACE_VARIABLE = "CORVI_PROJECT_WORKSPACE";
const PROJECT_ID_VARIABLE = "CORVI_PROJECT_ID";

/** Every variable that gives a pane its role, for whatever must clear them (a hermetic test run).
 * Read a role with `paneRoleOf`, never one of these on its own. */
export const PANE_ROLE_VARIABLES = [
  CHANGE_ID_VARIABLE,
  ORCHESTRATOR_WORKSPACE_VARIABLE,
  ORCHESTRATOR_PROJECT_VARIABLE,
  PROJECT_WORKSPACE_VARIABLE,
  PROJECT_ID_VARIABLE,
] as const;

/** What a Corvi pane is for. */
export type PaneRole =
  | { readonly role: "change"; readonly changeId: string }
  | { readonly role: "orchestrator"; readonly workspace: string; readonly project: string }
  | { readonly role: "project"; readonly workspace: string; readonly project: string };

const set = (value: string | undefined): value is string => value !== undefined && value !== "";

/** The pane's role, or undefined outside a Corvi pane. */
export const paneRoleOf = (env: Readonly<Record<string, string | undefined>>): PaneRole | undefined => {
  const workspace = env[ORCHESTRATOR_WORKSPACE_VARIABLE];
  const orchestrated = env[ORCHESTRATOR_PROJECT_VARIABLE];
  if (set(workspace) && set(orchestrated)) return { role: "orchestrator", workspace, project: orchestrated };
  const projectWorkspace = env[PROJECT_WORKSPACE_VARIABLE];
  const project = env[PROJECT_ID_VARIABLE];
  if (set(projectWorkspace) && set(project)) return { role: "project", workspace: projectWorkspace, project };
  const changeId = env[CHANGE_ID_VARIABLE];
  if (set(changeId)) return { role: "change", changeId };
  return undefined;
};

/** The variables that give a pane its role: the inverse of `paneRoleOf`. */
export const paneRoleVariables = (role: PaneRole): Readonly<Record<string, string>> => {
  switch (role.role) {
    case "change":
      return { [CHANGE_ID_VARIABLE]: role.changeId };
    case "orchestrator":
      return {
        [ORCHESTRATOR_WORKSPACE_VARIABLE]: role.workspace,
        [ORCHESTRATOR_PROJECT_VARIABLE]: role.project,
      };
    case "project":
      return { [PROJECT_WORKSPACE_VARIABLE]: role.workspace, [PROJECT_ID_VARIABLE]: role.project };
    default:
      return role satisfies never;
  }
};
