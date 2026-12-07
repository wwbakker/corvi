/**
 * A Corvi server process that shares nothing with the one you use: the environment that points
 * every path it writes at one directory.
 *
 * Used by the server tests (`apps/server/test/helpers.ts`, which re-exports it) and by
 * `bun run sandbox:server` (`scripts/sandbox-server.ts`), so a test server and a sandbox are
 * isolated by the same list — a variable added here isolates both.
 */
import { join } from "node:path";
import { isolatedEnv, withoutPaneVariables } from "./isolation.ts";

/** Environment for a spawned test server: the OS picks the port (`CORVI_PORT=0`), and every
 * path is the file's own tmp dir, so parallel workers share nothing — not the changes, the
 * config, the built page, or the cache file. The variables of a Corvi pane the suite was started
 * from are not passed on (`PANE_VARIABLES`): the server is nobody's pane, and a test sets the ones
 * it needs in `extra`. `ZDOTDIR` points zsh at startup files that do not
 * exist, so the terminals a test drives have the system's plain prompt, not the prompt and
 * plugins of whoever runs the suite — those move the cursor the terminal tests measure. */
export const serverEnv = (
  tmp: string,
  extra: Record<string, string> = {},
): Record<string, string | undefined> => ({
  ...withoutPaneVariables(process.env),
  ...isolatedEnv(tmp),
  CORVI_CACHE: join(tmp, "cache.json"),
  CORVI_PORT: "0",
  ZDOTDIR: join(tmp, "zdotdir"),
  ...extra,
});
