/** Whether a harness can run a subagent whose turns settle: its program is there to run, and the
 * Corvi extension it relays turns through is installed.
 *
 * A harness whose Corvi extension is linked globally (`globalExtension` on its implementation)
 * still starts without the link, does its work, and never reports a turn: Corvi would keep it
 * `working` for ever. A start is refused instead, naming the fix. The others load Corvi's extension
 * from the running checkout in every pane.
 *
 * The program is looked up on the PATH of the environment the pane is given, not the server's:
 * that is the PATH the pty's `execvp` searches. A missing one would end the window at once, and
 * the subagent would only be reported lost. */
import { Effect } from "effect";

import type { HarnessImplementation } from "@corvi/agents/harnesses";
import { HARNESSES } from "../../harnesses/registry.ts";
import {
  describeExtensionProblem,
  inspectGlobalExtension,
  type ExtensionDirs,
  type GlobalExtensionName,
} from "@corvi/agents/node";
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
        Effect.forEach(HARNESSES.globalExtensions, (extension) =>
          Effect.map(inspectGlobalExtension(extension, dirs), (inspection) => ({
            name: extension.name,
            problem: describeExtensionProblem(extension, inspection),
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
  harness: string,
): string | undefined => {
  const extension = HARNESSES.get(harness)?.globalExtension;
  return extension === undefined ? undefined : problems.get(extension.name);
};

/** Why a subagent on `harness` cannot be started now, or undefined when nothing stands in the
 * way: the refusal a start answers with. A harness without a global extension reads nothing. */
export const harnessStartProblem = (
  harness: HarnessImplementation,
  dirs: ExtensionDirs | undefined,
): Effect.Effect<string | undefined> => {
  const extension = harness.globalExtension;
  if (extension === undefined || dirs === undefined) return Effect.succeed(undefined);
  return Effect.map(inspectGlobalExtension(extension, dirs), (inspection) => {
    const problem = describeExtensionProblem(extension, inspection);
    return problem === undefined
      ? undefined
      : `cannot start an ${harness.id} subagent: ${problem}. Without it, the subagent's turns never reach Corvi`;
  });
};

/** Why a subagent on `harness` cannot be started on a worker of another machine that does not have
 * its program: what a start there is refused with. */
export const programMissingOn = (harness: HarnessImplementation, worker: string): string =>
  `cannot start an ${harness.id} subagent: \`${harness.program}\` is not on the PATH of the machine "${worker}". ` +
  "Install it on that machine, or put its directory on the PATH the machine was added with";

/** Why a subagent on `harness` cannot be started in a pane whose PATH is `path`: its program is
 * not on it. Undefined when it is. */
export const harnessProgramProblem = (
  harness: HarnessImplementation,
  path: string | undefined,
): string | undefined => {
  const program = harness.program;
  // An unset PATH finds nothing: never this process's own PATH in its place.
  return commandAvailable(program, path ?? "")
    ? undefined
    : `cannot start an ${harness.id} subagent: \`${program}\` is not on the pane's PATH (${path ?? "unset"}). ` +
        "Install it, or put its directory on the PATH Corvi is started with";
};
