/** Which `corvi` the suite tests: the one built from this checkout, or another. Read here only. */
import { join, resolve } from "node:path";
import { besideIn, CORVI, placeCorvi as place } from "@corvi/server-blood/node/beside";

const repository = resolve(import.meta.dirname, "../../..");

/** The program: the server and the command line are one. `scripts/test-run.ts` builds it before the suite runs. */
export const corvi = resolve(process.env.CORVI_SUITE_PROGRAM?.trim() || CORVI);

/** What an agent runs for a hook, before the name of the event: it calls the `corvi` on its own PATH. */
export const hookCommand = (agent: "claude" | "antigravity"): readonly string[] => [
  "sh",
  resolve(repository, "integrations", agent === "claude" ? "claude/bin/hook" : "antigravity/plugin/bin/hook"),
];

/** Put a `corvi` in `folder` that is the one under test. */
export const placeCorvi = (folder: string): Promise<void> => place(folder, corvi);

/** What the server needs beside it, as the variable that says where. */
export const programsBeside = (root: string): Promise<Record<string, string>> =>
  besideIn(join(root, "beside"), corvi);
