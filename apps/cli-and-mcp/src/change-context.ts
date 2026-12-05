/**
 * What a command acts as, without being told.
 *
 * A command runs for a change, for a workspace's orchestrator, or for neither. The role is never
 * "a change, if there is one": each alternative says what it has.
 *
 * Most explicit first: `--change` names a change whoever is asking; then
 * `CORVI_ORCHESTRATOR_WORKSPACE` (which the server seeds into the orchestrator's pane, and which
 * has no change); then `CORVI_CHANGE_ID` (seeded into every session of a change); then the
 * nearest `change.json` at or above the working directory. The last one is what makes
 * `corvi change show` work when you are already standing in a change.
 */
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";

/** The change file a directory carries. Kept as a literal, not imported: the CLI reads the
 * record's `id` field and nothing else, and a missing or newer record still has one. */
const CHANGE_FILE = "change.json";

/** The `id` of a parsed change record, or undefined when the text is not one. */
export const changeIdIn = (text: string): string | undefined => {
  try {
    const record: unknown = JSON.parse(text);
    if (typeof record !== "object" || record === null) return undefined;
    const id = (record as { id?: unknown }).id;
    return typeof id === "string" && id !== "" ? id : undefined;
  } catch {
    return undefined;
  }
};

/** Walk up from `start` until a directory holds a readable `change.json` with an id. */
export const changeIdFromDirectory = async (start: string): Promise<string | undefined> => {
  let dir = start;
  for (;;) {
    const text = await readFile(join(dir, CHANGE_FILE), "utf8").catch(() => undefined);
    if (text !== undefined) {
      const id = changeIdIn(text);
      if (id !== undefined) return id;
    }
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
};

/** What a command acts as: a change's agent (or anyone naming a change), a workspace's feedback
 * orchestrator, or neither. */
export type Role =
  | { readonly role: "change"; readonly changeId: string }
  | { readonly role: "orchestrator"; readonly workspace: string }
  | { readonly role: "none" };

export type RoleInput = {
  /** The change named explicitly: `--change`, or a tool call's `change`. */
  readonly flag?: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly cwd: string;
};

const set = (value: string | undefined): value is string => value !== undefined && value !== "";

export const resolveRole = async (input: RoleInput): Promise<Role> => {
  if (set(input.flag)) return { role: "change", changeId: input.flag };
  const workspace = input.env.CORVI_ORCHESTRATOR_WORKSPACE;
  if (set(workspace)) return { role: "orchestrator", workspace };
  const fromEnv = input.env.CORVI_CHANGE_ID;
  if (set(fromEnv)) return { role: "change", changeId: fromEnv };
  const fromDirectory = await changeIdFromDirectory(input.cwd);
  return fromDirectory === undefined ? { role: "none" } : { role: "change", changeId: fromDirectory };
};
