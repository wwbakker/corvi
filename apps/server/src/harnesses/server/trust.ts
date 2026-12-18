/** Trust a launch's directory before the window opens, for a harness that has its own trust question
 * (`trust` on its implementation), so it does not stop on it. Never a reason not to launch: a
 * failure is logged, and the program then asks as it would anyway. */
import { homedir } from "node:os";
import { dirname } from "node:path";
import { Effect } from "effect";

import type { HarnessImplementation } from "@corvi/agents/harnesses";
import type { Change } from "@corvi/changes/record";
import { childEnv } from "../../capabilities/env.ts";
import { changeDir } from "../../change/server/index.ts";

/** Trust `directory` for the harness in `change`'s window, whose environment adds `env` to the
 * server's (a harness profile may set the program's configuration directory). */
export const trustLaunch = (
  harness: HarnessImplementation,
  change: Pick<Change, "id" | "workspace">,
  directory: string,
  env: Readonly<Record<string, string | undefined>>,
): Effect.Effect<void> => trustUnder(harness, dirname(changeDir(change)), directory, env);

/** Trust the orchestrator's own directory for its harness. It belongs to no change, so it is not
 * under a changes root: it is its own root. Without this the program opens on its trust question,
 * and the prompt the user submits is typed into that question rather than into the program. */
export const trustOrchestratorLaunch = (
  harness: HarnessImplementation,
  directory: string,
  env: Readonly<Record<string, string | undefined>>,
): Effect.Effect<void> => trustUnder(harness, directory, directory, env);

const trustUnder = (
  harness: HarnessImplementation,
  root: string,
  directory: string,
  env: Readonly<Record<string, string | undefined>>,
): Effect.Effect<void> => {
  if (harness.trust === undefined) return Effect.void;
  // The environment the pane's program gets (`paneEnv` scrubs the server's the same way).
  const launchEnv = { ...childEnv(process.env), ...env };
  // The program finds its home as its own environment says.
  return harness.trust({ root, directory, env: launchEnv, home: launchEnv.HOME || homedir() });
};
