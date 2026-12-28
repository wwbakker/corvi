/** Which server and which command line the suite tests. Read here only. */
import { resolve } from "node:path";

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
