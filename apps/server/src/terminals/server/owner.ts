/**
 * Who a terminal window belongs to.
 *
 * A window is a change's, or a workspace's orchestrator's. The two are told apart by role, never
 * by an absent change: a change agent's owner always names its change, and the orchestrator's
 * names its workspace instead. What depends on the role (the pane's environment, the directory
 * its windows are described against) switches on it here and in `./window-env.ts`.
 *
 * The registry file and the terminal host know an owner only as a string, its key (`OwnerKey`). A
 * change's key is its id, so every record and host session written before owners existed still
 * reads as that change's. The orchestrator's key holds a `/`, which no change id can: a change id
 * names a directory.
 *
 * On disk the key keeps its older name: the registry file's top-level `changes` and a host
 * session's metadata field `change` hold owner keys, not change ids. Host sessions outlive a
 * server restart, so renaming those fields would need a migration for no gain; they are read and
 * written in one place each: `./registry.ts`, and `sessionOwnerKey` here (the metadata is written
 * where a window is opened, `./windows.ts`).
 */
import type { PaneRole } from "@corvi/contracts/pane-role";

/** A window's owner is the role its panes are given (`@corvi/contracts/pane-role`), so a new role
 * is a compile error here and wherever an owner is switched on. */
export type TerminalOwner = PaneRole;

export const changeOwner = (changeId: string): TerminalOwner => ({ role: "change", changeId });

export const orchestratorOwner = (workspace: string): TerminalOwner => ({
  role: "orchestrator",
  workspace,
});

/** An owner's name in the registry file and in a host session's metadata: a change id, or
 * `orchestrator/<workspace>`. Branded so a key is never mistaken for a change id. */
export type OwnerKey = string & { readonly __brand: "OwnerKey" };

const ORCHESTRATOR_KEY_PREFIX = "orchestrator/";

/** The owner's key. */
export const ownerKey = (owner: TerminalOwner): OwnerKey => {
  switch (owner.role) {
    case "change":
      return owner.changeId as OwnerKey;
    case "orchestrator":
      return `${ORCHESTRATOR_KEY_PREFIX}${owner.workspace}` as OwnerKey;
    default:
      return owner satisfies never;
  }
};

/** A key read back from the registry file or a host session's metadata. Every string is a key: one
 * without the orchestrator's prefix names a change. */
export const storedOwnerKey = (raw: string): OwnerKey => raw as OwnerKey;

/** The owner key a host session's metadata names, under the field's older name `change`. A
 * session opened without one belongs to no owner. */
export const sessionOwnerKey = (session: {
  readonly metadata?: Readonly<Record<string, string>>;
}): OwnerKey | undefined => {
  const raw = session.metadata?.change;
  return raw === undefined || raw === "" ? undefined : storedOwnerKey(raw);
};

/** The owner a key names. */
export const ownerOfKey = (key: OwnerKey): TerminalOwner =>
  key.startsWith(ORCHESTRATOR_KEY_PREFIX)
    ? orchestratorOwner(key.slice(ORCHESTRATOR_KEY_PREFIX.length))
    : changeOwner(key);

/** The owner, as a message names it. */
export const describeOwner = (owner: TerminalOwner): string => {
  switch (owner.role) {
    case "change":
      return `change ${owner.changeId}`;
    case "orchestrator":
      return `the orchestrator of ${owner.workspace}`;
    default:
      return owner satisfies never;
  }
};
