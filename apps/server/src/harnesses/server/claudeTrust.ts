/** Trust a claude launch's directory before the window opens, so it does not stop on Claude Code's
 * "Do you trust this folder?" (`@corvi/agents/claude-trust` says what is trusted and forgotten).
 * Never a reason not to launch: a failure is logged, and claude then asks as it would anyway. */
import { homedir } from "node:os";
import { dirname } from "node:path";
import { Effect } from "effect";

import { claudeAccountEnvironment, trustClaudeDirectory } from "@corvi/agents/node";
import type { Change } from "@corvi/changes/record";
import { childEnv } from "../../capabilities/env.ts";
import { changeDir } from "../../change/server/index.ts";

/** Trust `directory` for a claude in `change`'s window, whose environment adds `env` to the
 * server's (a harness profile may set `CLAUDE_CONFIG_DIR`), in the configuration of the account
 * that claude will run as. When that account cannot be looked up, the failure is logged and the
 * environment's own configuration is trusted, as before accounts were looked up. */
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
  Effect.gen(function* () {
    // The environment the pane's claude gets (`paneEnv` scrubs the server's the same way).
    const launchEnv = { ...childEnv(process.env), ...env };
    const accountEnv = yield* claudeAccountEnvironment(launchEnv).pipe(
      Effect.catchTag("ClaudeAccountError", (error) =>
        Effect.sync(() => {
          console.error(`could not look up claude's account for ${directory}: ${error.message}`);
          return launchEnv;
        }),
      ),
    );
    return yield* trustClaudeDirectory({
      changesRoot: root,
      directory,
      env: accountEnv,
      // The claude finds its home as its own environment says.
      home: launchEnv.HOME || homedir(),
    });
  }).pipe(
    Effect.asVoid,
    Effect.catchTag("ClaudeTrustError", (error) =>
      Effect.sync(() => console.error(`could not trust ${directory} for claude: ${error.message}`)),
    ),
  );
