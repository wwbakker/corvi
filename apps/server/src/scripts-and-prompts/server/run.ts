/** Running a change's scripts and prompts: the roots their files live in, the facts their text is
 * filled with, and the delivery over the change's terminal.
 *
 * Discovery is per request — a small directory read — so an edit or a new file needs no restart.
 * The client names a script or a prompt by key and never sends text; the file is resolved again at
 * run time, so the click always runs what is on disk now. */
import { basename } from "node:path";
import { Effect } from "effect";

import {
  findIn,
  mergePromptFiles,
  mergeScriptFiles,
  type Discovered,
  type Discovery,
  type PromptDiscovery,
  type RunnableFileInput,
  type ScriptDiscovery,
} from "@corvi/scripts-and-prompts/discovery";
import {
  deliverPrompt,
  deliverScript,
  type CandidateWindow,
  type DeliverContext,
  type Delivery,
  type DeliveryFailure,
} from "@corvi/scripts-and-prompts/deliver";
import type { Prompt } from "@corvi/scripts-and-prompts/prompt";
import { renderTemplate } from "@corvi/scripts-and-prompts/render";
import type { Script } from "@corvi/scripts-and-prompts/script";
import { nameOf } from "@corvi/markdown/scoped";
import type { PromptSummaryDto, RunResultDto, ScriptSummaryDto } from "@corvi/contracts/scripts-and-prompts";
import type { ConfigFileType } from "@corvi/contracts/config-files";
import { BadRequestError } from "@corvi/contracts/errors";
import type { Change, ProvisionResult } from "@corvi/changes/record";
import type { ChangePhase } from "@corvi/contracts/changes";
import { changeDir, factsFor } from "../../change/server/index.ts";
import { hasWorkflow, WORKFLOW_PROMPT_ID } from "../../change-workflow/server/workflow.ts";
import {
  configSourcesFor,
  discoveryInputOf,
  typedFiles,
  type ConfigSources,
} from "../../capabilities/configFiles.ts";
import { ensureActiveHostWindow, listWindows } from "../../terminals/server/index.ts";
import { userHarnessProfileLaunch } from "../../harnesses/server/index.ts";
import { runSessions } from "../../terminals/server/run-sessions.ts";
import { changeOwner } from "../../terminals/server/owner.ts";

/** The files of one type in some sources that read and are not empty, in source order. */
const inputsOf = (sources: ConfigSources, type: ConfigFileType): Effect.Effect<RunnableFileInput[]> =>
  Effect.map(typedFiles(sources, type), (files) =>
    files.filter((file) => file.readable && file.text !== "").map(discoveryInputOf),
  );

/** The scripts in some sources: every `.script.md` that reads and is not empty. */
export const discoverScriptsIn = (sources: ConfigSources): Effect.Effect<ScriptDiscovery> =>
  Effect.map(inputsOf(sources, "script"), mergeScriptFiles);

/** The prompts in some sources: every `.prompt.md` that reads and is not empty. */
export const discoverPromptsIn = (sources: ConfigSources): Effect.Effect<PromptDiscovery> =>
  Effect.map(inputsOf(sources, "prompt"), mergePromptFiles);

/** Every script one change can see: the built-ins, its workspace's and its checkouts'. */
export const scriptDiscoveryFor = (change: Change): Effect.Effect<ScriptDiscovery> =>
  Effect.flatMap(configSourcesFor(change), discoverScriptsIn);

/** Every prompt one change can see: the built-ins, its workspace's and its checkouts'. */
export const promptDiscoveryFor = (change: Change): Effect.Effect<PromptDiscovery> =>
  Effect.flatMap(configSourcesFor(change), discoverPromptsIn);

/** What a script and a prompt have in common, as the runner needs it. */
type Runnable = Script | Prompt;

const summaryOf = <T extends Runnable>(
  found: Discovered<T>,
): {
  key: string;
  label: string;
  target: T["target"];
  source: Discovered<T>["source"];
  sourceLabel?: string;
} => ({
  key: found.key,
  label: found.value.label,
  target: found.value.target,
  source: found.source,
  ...(found.sourceLabel === undefined ? {} : { sourceLabel: found.sourceLabel }),
});

/** Whether a file is offered in this phase: one that names no phases is offered in every one. */
const offeredIn = (found: Discovered<Runnable>, state: ChangePhase): boolean =>
  found.value.phases === undefined || found.value.phases.some((phase) => phase === state);

/** What this change may run, by phase: a file that names its phases is offered only in them, and
 * one turned off (`enabled: false`) is not offered at all — it still shadows the less specific
 * files of its id. The menu filters further by the window you are on. */
const offered = <T extends Runnable>(discovery: Discovery<T>, change: Change): readonly Discovered<T>[] => {
  const state = change.state ?? "Implementation";
  return discovery.entries.filter((found) => found.value.enabled && offeredIn(found, state));
};

export const listScriptsFor = (change: Change): Effect.Effect<readonly ScriptSummaryDto[]> =>
  Effect.map(scriptDiscoveryFor(change), (discovery) => offered(discovery, change).map(summaryOf));

export const listPromptsFor = (change: Change): Effect.Effect<readonly PromptSummaryDto[]> =>
  Effect.map(promptDiscoveryFor(change), (discovery) => offered(discovery, change).map(summaryOf));

/** A delivery with nowhere to go, or a write that would not land: both are refusals at the
 * route boundary, not server faults. */
const asBadRequest = (failure: BadRequestError | DeliveryFailure, label?: string): BadRequestError => {
  if (failure instanceof BadRequestError) return failure;
  if (!("_tag" in failure)) return new BadRequestError({ message: failure.message });
  if (failure._tag === "NoWindowToRunIn") return new BadRequestError({ message: "no window to run this in" });
  const named = label === undefined ? "this" : `"${label}"`;
  return new BadRequestError({
    message:
      failure.want === "agent"
        ? `${named} pastes into an agent window; "${failure.window.label}" is a shell`
        : `${named} runs in a shell; "${failure.window.label}" is an agent window`,
  });
};

/** The file a key names, offered and on, or why it cannot run. */
const resolveRunnable = <T extends Runnable>(
  change: Change,
  discovery: Discovery<T>,
  key: string,
  noun: "script" | "prompt",
): Effect.Effect<Discovered<T>, BadRequestError> =>
  Effect.gen(function* () {
    // A key, a path or a bare name. A key names that one file (`builtin:brief` the shipped one,
    // even where a workspace's file hides it); a bare name (`brief`) names the most specific file
    // that has it.
    const match = findIn(discovery, key);
    if (match.kind === "ambiguous") {
      return yield* new BadRequestError({
        message: `"${key}" names several ${noun}s: ${match.entries.map((one) => one.key).join(", ")}`,
      });
    }
    if (match.kind === "none") return yield* new BadRequestError({ message: `no such ${noun}: ${key}` });
    const found = match.entry;
    if (!found.value.enabled) {
      return yield* new BadRequestError({ message: `"${found.value.label}" is turned off` });
    }
    const state = change.state ?? "Implementation";
    if (!offeredIn(found, state)) {
      return yield* new BadRequestError({ message: `"${found.value.label}" is not offered in ${state}` });
    }
    return found;
  });

/** Fill a file's body and hand it to its delivery, with the change's windows and harness. */
const runResolved = <T extends Runnable>(
  change: Change,
  sources: ConfigSources,
  found: Discovered<T>,
  mode: "shell" | "text",
  explicitWindow: string | undefined,
  deliver: (context: DeliverContext) => Effect.Effect<Delivery, DeliveryFailure>,
  shellFirst: boolean,
): Effect.Effect<RunResultDto, BadRequestError> =>
  Effect.gen(function* () {
    // A repository's own file can name the checkout it came from, whatever its clone is called;
    // any other file's `{checkout}` is the change's directory.
    const checkout =
      found.source === "repository"
        ? sources.bases.repositories.find((base) => base.name === found.sourceLabel)?.dir
        : undefined;
    const text = renderTemplate(
      found.value.body,
      { ...factsFor(change), ...(checkout === undefined ? {} : { checkout }) },
      mode,
    );

    const dir = changeDir(change);
    // A run should not be blocked by a harness profile file that broke since the pane opened: a
    // window it starts then keeps today's environment, and the warning is logged.
    const harness = yield* userHarnessProfileLaunch(change).pipe(
      Effect.catch((error) =>
        Effect.sync(() => {
          console.error(error.message);
          return undefined;
        }),
      ),
    );
    // A script for the window you are on, in a change with no window at all, gets a shell to
    // deliver into; a window it already has is what it runs in. Finding the window and opening
    // one are one registry step, so two runs arriving together cannot each open a shell. A prompt
    // for the window you are on needs an agent there, which a fresh shell is not — delivery
    // refuses it — and any other target starts its own window or finds an agent's, so a shell
    // opened for them would be left behind unused.
    if (shellFirst) {
      yield* ensureActiveHostWindow(changeOwner(change.id), dir, { cols: 100, rows: 30 }, async () =>
        harness === undefined ? {} : { env: harness.env, harness: harness.key },
      ).pipe(Effect.mapError((failure) => new BadRequestError({ message: failure.message })));
    }
    const windows = yield* listWindows(changeOwner(change.id));
    const candidates: readonly CandidateWindow[] = windows.map((window) => ({
      window: window.id,
      label: window.label,
      kind: window.icon === "agent" ? "agent" : "plain",
      active: window.active,
    }));
    const delivery = yield* deliver({
      changeId: change.id,
      changeDir: dir,
      key: found.key,
      text,
      candidates,
      explicitWindow,
      ...(harness?.env === undefined ? {} : { env: harness.env }),
      ...(harness?.key === undefined ? {} : { harness: harness.key }),
    }).pipe(Effect.mapError((failure) => asBadRequest(failure, found.value.label)));
    return {
      submitted: delivery.submitted,
      started: delivery.started,
      ...(delivery.window === undefined ? {} : { window: delivery.window }),
    };
  }).pipe(Effect.mapError((failure) => asBadRequest(failure)));

const refuseCompleted = (change: Change): Effect.Effect<void, BadRequestError> =>
  change.completedAt
    ? Effect.fail(new BadRequestError({ message: "this change is completed: its terminal is gone" }))
    : Effect.void;

/** Run one script of this change, without opening the terminal first: a script for the window you
 * are on gets a shell when the change has none, and one into a new window starts its own. */
export const runScriptFor = (
  change: Change,
  key: string,
  explicitWindow?: string,
): Effect.Effect<RunResultDto, BadRequestError> =>
  Effect.gen(function* () {
    yield* refuseCompleted(change);
    const sources = yield* configSourcesFor(change);
    const found = yield* resolveRunnable(change, yield* discoverScriptsIn(sources), key, "script");
    return yield* runResolved(
      change,
      sources,
      found,
      "shell",
      explicitWindow,
      (context) => deliverScript(runSessions, found.value, context),
      found.value.target === "active",
    );
  });

/** Send one prompt of this change. A prompt for the window you are on needs the agent you are
 * looking at, so it is refused on a shell or in a windowless change; `agent` and `new` find or start
 * their own window. */
export const runPromptFor = (
  change: Change,
  key: string,
  explicitWindow?: string,
): Effect.Effect<RunResultDto, BadRequestError> =>
  Effect.gen(function* () {
    yield* refuseCompleted(change);
    const sources = yield* configSourcesFor(change);
    const found = yield* resolveRunnable(change, yield* discoverPromptsIn(sources), key, "prompt");
    // Following a workflow the change does not have yet sends the agent looking for nothing: the
    // user attaches one first.
    if (nameOf(found.id) === WORKFLOW_PROMPT_ID && !(yield* hasWorkflow(change))) {
      return yield* new BadRequestError({
        message: `"${found.value.label}" needs a workflow: attach one on the change's Workflow tab first`,
      });
    }
    return yield* runResolved(
      change,
      sources,
      found,
      "text",
      explicitWindow,
      (context) => deliverPrompt(runSessions, found.value, context),
      false,
    );
  });

/** Run a change's `onCreate` scripts, each once in a window of its own, in discovery order: what a
 * freshly made worktree needs before it is used (its dependencies, say). `checkedOut` names the
 * repository paths whose checkouts were just made: what a checkout run reported, or the one the
 * card retried. They run only when at least one of those is a new worktree, and a repository's own
 * script only when its checkout is one of them — never in a checkout used in place, which is the
 * user's own, nor again in a worktree that was already there. A checkout that failed holds back
 * only its own repository's scripts; its retry runs them. A script that is turned off or not
 * offered in the change's phase does not run. Nothing here undoes the change: a script that cannot
 * start is reported by its label, and the others still run. The caller does not wait for the
 * commands themselves — they run in their windows. */
export const runCreateScriptsFor = (
  change: Change,
  checkedOut: readonly string[],
): Effect.Effect<readonly ProvisionResult[]> =>
  Effect.gen(function* () {
    const made = new Set(checkedOut);
    const newRepositories = new Set(
      (change.checkouts ?? [])
        .filter((spec) => spec.location === "new" && made.has(spec.path))
        .map((spec) => basename(spec.path)),
    );
    if (newRepositories.size === 0) return [];
    const due = offered(yield* scriptDiscoveryFor(change), change).filter(
      (found) =>
        found.value.onCreate &&
        (found.source !== "repository" || newRepositories.has(found.sourceLabel ?? "")),
    );
    const failures: ProvisionResult[] = [];
    for (const found of due) {
      const run = yield* Effect.result(runScriptFor(change, found.key));
      if (run._tag === "Failure") {
        failures.push({
          integration: "scripts",
          ok: false,
          error: `${found.value.label}: ${run.failure.message}`,
        });
      }
    }
    return failures;
  });
