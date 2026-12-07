/** Whether a harness can run a subagent whose turns settle: its program is there to run, and the
 * Corvi extension it relays turns through is installed.
 *
 * agy and opencode load Corvi's plugin from a global link (`@corvi/agents/node`'s
 * `globalExtensions`). Without it the subagent still starts, does its work, and never reports a
 * turn: Corvi would keep it `working` for ever. A start is refused instead, naming the fix. claude
 * and pi load Corvi's extension from the running checkout in every pane.
 *
 * The program is looked up on the PATH of the environment the pane is given, not the server's:
 * that is the PATH the pty's `execvp` searches. A missing one would end the window at once, and
 * the subagent would only be reported lost. */
import { Effect } from "effect";

import { harnessProgram } from "@corvi/agents/harness";

import {
  GLOBAL_EXTENSIONS,
  describeExtensionProblem,
  globalExtensionOf,
  inspectGlobalExtension,
  type ExtensionDirs,
  type GlobalExtensionName,
} from "@corvi/agents/node";
import type { Harness } from "@corvi/contracts/harness-profiles";
import { commandAvailable } from "../../capabilities/os.ts";

/** What is wrong with each global extension now, by name: one sentence with the fix, as
 * `describeExtensionProblem` says it. Empty when nothing is wrong, or when this process manages
 * no global extensions (`dirs` undefined, a test runtime). Read once per start, view or await. */
export const extensionProblems = (
  dirs: ExtensionDirs | undefined,
): Effect.Effect<ReadonlyMap<GlobalExtensionName, string>> =>
  dirs === undefined
    ? Effect.succeed(new Map())
    : Effect.map(
        Effect.forEach(GLOBAL_EXTENSIONS, (name) =>
          Effect.map(inspectGlobalExtension(name, dirs), (inspection) => ({
            name,
            problem: describeExtensionProblem(name, inspection),
          })),
        ),
        (found) =>
          new Map(
            found.flatMap(({ name, problem }) => (problem === undefined ? [] : [[name, problem] as const])),
          ),
      );

/** The problem standing in the way of `harness`'s extension, if it depends on one. */
export const problemFor = (
  problems: ReadonlyMap<GlobalExtensionName, string>,
  harness: Harness,
): string | undefined => {
  const extension = globalExtensionOf(harness);
  return extension === undefined ? undefined : problems.get(extension);
};

/** Why a subagent on `harness` cannot be started now, or undefined when nothing stands in the
 * way: the refusal a start answers with. A harness without a global extension reads nothing. */
export const harnessStartProblem = (
  harness: Harness,
  dirs: ExtensionDirs | undefined,
): Effect.Effect<string | undefined> => {
  const extension = globalExtensionOf(harness);
  if (extension === undefined || dirs === undefined) return Effect.succeed(undefined);
  return Effect.map(inspectGlobalExtension(extension, dirs), (inspection) => {
    const problem = describeExtensionProblem(extension, inspection);
    return problem === undefined
      ? undefined
      : `cannot start an ${harness} subagent: ${problem}. Without it, the subagent's turns never reach Corvi`;
  });
};

/** Why a subagent on `harness` cannot be started in a pane whose PATH is `path`: its program is
 * not on it. Undefined when it is. */
export const harnessProgramProblem = (harness: Harness, path: string | undefined): string | undefined => {
  const program = harnessProgram(harness);
  // An unset PATH finds nothing: never this process's own PATH in its place.
  return commandAvailable(program, path ?? "")
    ? undefined
    : `cannot start an ${harness} subagent: \`${program}\` is not on the pane's PATH (${path ?? "unset"}). ` +
        "Install it, or put its directory on the PATH Corvi is started with";
};
