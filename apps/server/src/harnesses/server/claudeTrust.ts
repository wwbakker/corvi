/** Trust a claude launch's directory before the window opens, so it does not stop on Claude Code's
 * "Do you trust this folder?" (`@corvi/agents/claude-trust` says what is trusted and forgotten).
 * Never a reason not to launch: a failure is logged, and claude then asks as it would anyway. */
import { homedir } from "node:os";
import { dirname } from "node:path";
import { Effect } from "effect";

import { trustClaudeDirectory } from "@corvi/agents/node";
import type { Change } from "@corvi/changes/record";
import { changeDir } from "../../change/server/index.ts";

/** Trust `directory` for a claude in `change`'s window, whose environment adds `env` to the
 * server's (a harness profile may set `CLAUDE_CONFIG_DIR`). */
export const trustClaudeLaunch = (
  change: Pick<Change, "id" | "workspace">,
  directory: string,
  env: Readonly<Record<string, string | undefined>>,
): Effect.Effect<void> => trustUnder(dirname(changeDir(change)), directory, env);

/** Trust the orchestrator's own directory for its claude. It belongs to no change, so it is not
 * under a changes root: it is its own root. Without this its claude opens on the trust question,
 * and the prompt the user submits is typed into that question rather than into claude. */
export const trustClaudeOrchestrator = (
  directory: string,
  env: Readonly<Record<string, string | undefined>>,
): Effect.Effect<void> => trustUnder(directory, directory, env);

const trustUnder = (
  root: string,
  directory: string,
  env: Readonly<Record<string, string | undefined>>,
): Effect.Effect<void> =>
  Effect.suspend(() =>
    trustClaudeDirectory({
      changesRoot: root,
      directory,
      env: { ...process.env, ...env },
      home: homedir(),
    }),
  ).pipe(
    Effect.asVoid,
    Effect.catch((error) =>
      Effect.sync(() => console.error(`could not trust ${directory} for claude: ${error.message}`)),
    ),
  );
