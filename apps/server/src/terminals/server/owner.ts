/**
 * Who a terminal window belongs to.
 *
 * A window is a change's, or a workspace's orchestrator's. The two are told apart by role, never
 * by an absent change: a change agent's owner always names its change, and the orchestrator's
 * names its workspace instead. What depends on the role (the pane's environment, the directory
 * its windows are described against) switches on it here and in `./window-env.ts`.
 *
 * The registry file and the terminal host know an owner only as a string, its key. A change's key
 * is its id, so every record and host session written before owners existed still reads as that
 * change's. The orchestrator's key holds a `/`, which no change id can: a change id names a
 * directory.
 */

export type TerminalOwner =
  | { readonly role: "change"; readonly changeId: string }
  | { readonly role: "orchestrator"; readonly workspace: string };

export const changeOwner = (changeId: string): TerminalOwner => ({ role: "change", changeId });

export const orchestratorOwner = (workspace: string): TerminalOwner => ({
  role: "orchestrator",
  workspace,
});

const ORCHESTRATOR_KEY_PREFIX = "orchestrator/";

/** The owner's name in the registry file and in a host session's metadata. */
export const ownerKey = (owner: TerminalOwner): string =>
  owner.role === "change" ? owner.changeId : `${ORCHESTRATOR_KEY_PREFIX}${owner.workspace}`;

/** The owner a registry key or a host session's metadata names. */
export const ownerOfKey = (key: string): TerminalOwner =>
  key.startsWith(ORCHESTRATOR_KEY_PREFIX)
    ? orchestratorOwner(key.slice(ORCHESTRATOR_KEY_PREFIX.length))
    : changeOwner(key);

/** The owner, as a message names it. */
export const describeOwner = (owner: TerminalOwner): string =>
  owner.role === "change" ? `change ${owner.changeId}` : `the orchestrator of ${owner.workspace}`;
