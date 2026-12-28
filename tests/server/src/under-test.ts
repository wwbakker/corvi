/** Which server and which command line the suite tests. Read here only. */
import { resolve } from "node:path";

const repository = resolve(import.meta.dirname, "../../..");

const program = (name: string): readonly string[] | undefined => {
  const path = process.env[name]?.trim();
  return path ? [resolve(path)] : undefined;
};

/** How the server is started; its settings are all in its environment. */
export const serverCommand = program("CORVI_SUITE_SERVER") ?? ["node", "apps/server/src/server.ts"];

/** How `corvi` is started, before its own arguments. */
export const cliCommand = program("CORVI_SUITE_CLI") ?? [
  "sh",
  resolve(repository, "apps/cli-and-mcp/bin/corvi"),
];

/** Where the server is started: the one in TypeScript finds its page and its sources from here. */
export const serverDirectory = repository;
