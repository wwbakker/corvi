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

/** How the server is started; its settings are all in its environment. */
export const serverCommand = program("CORVI_SUITE_SERVER") ?? [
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

/** The checkout that the server in TypeScript runs from, which it tells its clients. */
export const serverDirectory = repository;

/** What a server that is a program of its own needs beside it, and does not have where it was built: the terminal
 * host, and `corvi` for the terminals. Answers the variables that say where. */
export const programsBeside = async (root: string): Promise<Record<string, string>> => {
  if (!process.env.CORVI_SUITE_SERVER?.trim()) return {};
  const folder = join(root, "beside");
  if (!existsSync(folder)) {
    await mkdir(folder, { recursive: true });
    await symlink(hostProgram(), join(folder, HOST_PROGRAM));
    const words = cliCommand.map((word) => `'${word}'`).join(" ");
    await writeFile(join(folder, "corvi"), `#!/bin/sh\nexec ${words} "$@"\n`);
    await chmod(join(folder, "corvi"), 0o755);
  }
  return { CORVI_PROGRAMS: folder };
};
