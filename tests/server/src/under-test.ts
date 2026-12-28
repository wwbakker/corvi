/** Which server and which command line the suite tests. Read here only. */
import { existsSync } from "node:fs";
import { chmod, mkdir, symlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { HOST_PROGRAM, hostProgram } from "@corvi/terminal-host/node/host-identity";

const repository = resolve(import.meta.dirname, "../../..");

const program = (name: string): readonly string[] | undefined => {
  const path = process.env[name]?.trim();
  return path ? [resolve(path)] : undefined;
};

const built = program("CORVI_SUITE_SERVER");
/** Whether the server is a program of its own. */
export const isBuilt = built !== undefined;
/** How the server is started; its settings are all in its environment. The program is `corvi`, which is the command line
 * too: both variables can name the same one. */
export const serverCommand = (built && [...built, "serve"]) ?? [
  "node",
  resolve(repository, "apps/server/src/server.ts"),
];

/** Where a server is started: in its own folder, but the one in TypeScript finds its page from the checkout. */
export const startFolder = (root: string): string =>
  process.env.CORVI_SUITE_SERVER?.trim() ? root : repository;

/** How `corvi` is started, before its own arguments. */
export const cliCommand = program("CORVI_SUITE_CLI") ?? [
  "sh",
  resolve(repository, "apps/cli-and-mcp/bin/corvi"),
];

/** What an agent runs for a hook, before the name of the event. */
export const hookCommand = (agent: "claude" | "antigravity"): readonly string[] =>
  process.env.CORVI_SUITE_CLI?.trim()
    ? [...cliCommand, "hook", agent]
    : [
        "sh",
        resolve(
          repository,
          "integrations",
          agent === "claude" ? "claude/bin/hook" : "antigravity/plugin/bin/hook",
        ),
      ];

/** What a server that is a program of its own needs beside it, and does not have where it was built: the terminal
 * host, Corvi's parts for the harnesses, and `corvi` for the terminals. Answers the variables that say where. */
export const programsBeside = async (root: string): Promise<Record<string, string>> => {
  if (!process.env.CORVI_SUITE_SERVER?.trim()) return {};
  const folder = join(root, "beside");
  if (!existsSync(folder)) {
    await mkdir(folder, { recursive: true });
    await symlink(hostProgram(), join(folder, HOST_PROGRAM));
    await symlink(resolve(repository, "integrations"), join(folder, "integrations"));
    const words = cliCommand.map((word) => `'${word}'`).join(" ");
    await writeFile(join(folder, "corvi"), `#!/bin/sh\nexec ${words} "$@"\n`);
    await chmod(join(folder, "corvi"), 0o755);
  }
  return { CORVI_PROGRAMS: folder };
};
