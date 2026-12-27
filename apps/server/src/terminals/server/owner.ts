/**
 * Who a terminal window belongs to.
 *
 * A window is a change's or a project's. They are told apart by role, never by an absent change: a change
 * agent's owner always names its change, a project's a workspace and a project of it. What depends on the
 * role (the pane's environment, the directory its windows are described against) switches on it here and in
 * `./window-env.ts`.
 *
 * The registry file and the terminal host know an owner only as a string, its key (`OwnerKey`). A
 * change's key is its id, so every record and host session written before owners existed still
 * reads as that change's. The other keys hold a `/`, which no change id can: a change id names a
 * directory. So does a project's id, and a workspace's is checked for one, so a project's key has one
 * reading.
 *
 * On disk the key keeps its older name: the registry file's top-level `changes` and a host
 * session's metadata field `change` hold owner keys, not change ids. Host sessions outlive a
 * server restart, so renaming those fields would need a migration for no gain; they are read and
 * written in one place each: `./registry.ts`, and `sessionOwnerKey` here (the metadata is written
 * where a window is opened, `./windows.ts`).
 */
import type { PaneRole } from "@corvi/contracts/pane-role";
import { projectOfWindowsKey, projectWindowsKey, type ProjectRef } from "@corvi/contracts/projects";

/** A window's owner is the role its panes are given (`@corvi/contracts/pane-role`), so a new role
 * is a compile error here and wherever an owner is switched on. */
export type TerminalOwner = PaneRole;

export const changeOwner = (changeId: string): TerminalOwner => ({ role: "change", changeId });

export const projectOwner = (workspace: string, project: string): TerminalOwner => ({
  role: "project",
  workspace,
  project,
});

/** An owner's name in the registry file and in a host session's metadata: a change id, or
 * `project/<workspace>/<project>`. Branded so a key is never
 * mistaken for a change id. */
export type OwnerKey = string & { readonly __brand: "OwnerKey" };

/** What the keys of orchestrators' own panes began with, while they had any. */
const FORMER_ORCHESTRATOR_PREFIX = "orchestrator/";

/** The owner's key. */
export const ownerKey = (owner: TerminalOwner): OwnerKey => {
  switch (owner.role) {
    case "change":
      return owner.changeId as OwnerKey;
    case "project":
      return projectWindowsKey(owner.workspace, owner.project) as OwnerKey;
    default:
      return owner satisfies never;
  }
};

/** A key read back from the registry file or a host session's metadata. Every string is a key: one
 * without a prefix names a change. */
export const storedOwnerKey = (raw: string): OwnerKey => raw as OwnerKey;

/** The owner key a host session's metadata names, under the field's older name `change`. A
 * session opened without one belongs to no owner. */
export const sessionOwnerKey = (session: {
  readonly metadata?: Readonly<Record<string, string>>;
}): OwnerKey | undefined => {
  const raw = session.metadata?.change;
  return raw === undefined || raw === "" ? undefined : storedOwnerKey(raw);
};

/** Whether the key is of an orchestrator's own pane, a project's or a whole workspace's: what still runs
 * under one is ended (`orchestrator/server/former-panes.ts`). */
export const isFormerOrchestratorKey = (key: OwnerKey): boolean => key.startsWith(FORMER_ORCHESTRATOR_PREFIX);

/** The owner a key names. A former orchestrator's is its project, under another key than the project's own. */
export const ownerOfKey = (key: OwnerKey): TerminalOwner => {
  if (isFormerOrchestratorKey(key)) {
    const [workspace = "", project = ""] = key.slice(FORMER_ORCHESTRATOR_PREFIX.length).split("/");
    return projectOwner(workspace, project);
  }
  const project = projectOfWindowsKey(key);
  return project === undefined ? changeOwner(key) : projectOwner(project.workspace, project.project);
};

/** The owner, as an event of its terminals names it. */
export const eventOwner = (owner: TerminalOwner): { readonly change: string } | ProjectRef => {
  switch (owner.role) {
    case "change":
      return { change: owner.changeId };
    case "project":
      return { workspace: owner.workspace, project: owner.project };
    default:
      return owner satisfies never;
  }
};

/** The owner, as a message names it. */
export const describeOwner = (owner: TerminalOwner): string => {
  switch (owner.role) {
    case "change":
      return `change ${owner.changeId}`;
    case "project":
      return `project ${owner.project} of ${owner.workspace}`;
    default:
      return owner satisfies never;
  }
};
