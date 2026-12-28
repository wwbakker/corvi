/** Which `corvi` the suite tests: the one built from this checkout, or another. Read here only. */
import { existsSync } from "node:fs";
import { chmod, mkdir, symlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { HOST_PROGRAM, hostProgram } from "@corvi/terminal-host/node/host-identity";

const repository = resolve(import.meta.dirname, "../../..");

/** The program: the server and the command line are one. `scripts/test-run.ts` builds it before the suite runs. */
export const corvi = resolve(
  repository,
  process.env.CORVI_SUITE_PROGRAM?.trim() || "apps/server-blood/out/corvi",
);

/** What an agent runs for a hook, before the name of the event: it calls the `corvi` on its own PATH. */
export const hookCommand = (agent: "claude" | "antigravity"): readonly string[] => [
  "sh",
  resolve(repository, "integrations", agent === "claude" ? "claude/bin/hook" : "antigravity/plugin/bin/hook"),
];

/** Put a `corvi` in `folder` that is the one under test. */
export const placeCorvi = async (folder: string): Promise<void> => {
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, "corvi"), `#!/bin/sh\nexec '${corvi}' "$@"\n`);
  await chmod(join(folder, "corvi"), 0o755);
};

/** What the server needs beside it, and does not have where it was built: the terminal host, Corvi's parts for the
 * harnesses, and `corvi` for the terminals. Answers the variable that says where. */
export const programsBeside = async (root: string): Promise<Record<string, string>> => {
  const folder = join(root, "beside");
  if (!existsSync(folder)) {
    await placeCorvi(folder);
    await symlink(hostProgram(), join(folder, HOST_PROGRAM));
    await symlink(resolve(repository, "integrations"), join(folder, "integrations"));
  }
  return { CORVI_PROGRAMS: folder };
};
