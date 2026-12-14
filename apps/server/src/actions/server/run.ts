/** Running an action for a change: the roots its files live in, the facts its text is filled
 * with, and the delivery over the change's terminal.
 *
 * Discovery is per request — a small directory read — so an edit or a new file needs no restart.
 * The client names an action by key and never sends text; the file is resolved again at run
 * time, so the click always runs what is on disk now. */
import { basename } from "node:path";
import { Effect } from "effect";

import {
  findAction,
  mergeActionFiles,
  type DiscoveredAction,
  type Discovery,
} from "@corvi/actions/discovery";
import { deliverAction, type CandidateWindow, type DeliveryFailure } from "@corvi/actions/deliver";
import { renderActionBody } from "@corvi/actions/render";
import { nameOf } from "@corvi/markdown/scoped";
import type { ActionSummaryDto, RunActionResultDto } from "@corvi/contracts/actions";
import { BadRequestError } from "@corvi/contracts/errors";
import type { Change, ProvisionResult } from "@corvi/changes/record";
import type { ChangePhase } from "@corvi/contracts/changes";
import { changeDir, factsFor } from "../../change/server/index.ts";
import { hasWorkflow, WORKFLOW_ACTION_ID } from "../../change-workflow/server/workflow.ts";
import { ACTION_FILE_KINDS, isActionFileType } from "@corvi/contracts/config-files";
import {
  configSourcesFor,
  discoveryInputOf,
  readRoot,
  type ConfigSources,
} from "../../capabilities/configFiles.ts";
import { ensureActiveHostWindow, listWindows } from "../../terminals/server/index.ts";
import { userHarnessProfileLaunch } from "../../harnesses/server/index.ts";
import { actionSessions } from "../../terminals/server/action-sessions.ts";
import { changeOwner } from "../../terminals/server/owner.ts";

/** The actions in some sources: every `.script.md` and `.prompt.md` that reads and is not empty,
 * in source order, each of the kind its extension says. */
export const discoverActionsIn = (sources: ConfigSources): Effect.Effect<Discovery> =>
  Effect.map(
    Effect.forEach(
      sources.roots.filter((root) => root.source !== "builtin"),
      readRoot,
    ),
    (all) =>
      mergeActionFiles(
        all
          .flat()
          .flatMap((file) =>
            isActionFileType(file.type) && file.readable && file.text !== ""
              ? [{ ...discoveryInputOf(file), kind: ACTION_FILE_KINDS[file.type] }]
              : [],
          ),
      ),
  );

/** Every action one change can see: Global, its workspace and its checkouts. */
export const actionDiscoveryFor = (change: Change): Effect.Effect<Discovery> =>
  Effect.flatMap(configSourcesFor(change), discoverActionsIn);

const summaryOf = (found: DiscoveredAction): ActionSummaryDto => ({
  key: found.key,
  label: found.action.label,
  kind: found.action.kind,
  target: found.action.target,
  source: found.source,
  sourceLabel: found.sourceLabel,
});

/** The actions this change may run, by phase: an action that names its phases is offered only
 * in them, and one turned off (`enabled: false`) is not offered at all — it still shadows the
 * less specific files of its id. Everything else discoverable is listed; the menu filters
 * further by the window you are on. */
export const listActionsFor = (change: Change): Effect.Effect<readonly ActionSummaryDto[]> =>
  Effect.gen(function* () {
    const discovery = yield* actionDiscoveryFor(change);
    const state = change.state ?? "Implementation";
    return discovery.actions
      .filter((found) => found.action.enabled && offeredIn(found, state))
      .map(summaryOf);
  });

/** Whether an action is offered in this phase: one that names no phases is offered in every one. */
const offeredIn = (found: DiscoveredAction, state: ChangePhase): boolean =>
  found.action.phases === undefined || found.action.phases.some((phase) => phase === state);

/** A delivery with nowhere to go, or a write that would not land: both are refusals at the
 * route boundary, not server faults. */
const asBadRequest = (failure: BadRequestError | DeliveryFailure, label?: string): BadRequestError => {
  if (failure instanceof BadRequestError) return failure;
  if (!("_tag" in failure)) return new BadRequestError({ message: failure.message });
  if (failure._tag === "NoWindowForAction")
    return new BadRequestError({ message: "no window to run this in" });
  const action = label === undefined ? "this action" : `"${label}"`;
  return new BadRequestError({
    message:
      failure.want === "agent"
        ? `${action} pastes into an agent window; "${failure.window.label}" is a shell`
        : `${action} runs in a shell; "${failure.window.label}" is an agent window`,
  });
};

/** Run one action of this change, without opening the terminal first: a command for the window
 * you are on gets a shell when the change has none, and the other targets start or find their own
 * window. A prompt for the window you are on needs the agent you are looking at, so it is refused
 * on a shell or in a windowless change. */
export const runActionFor = (
  change: Change,
  key: string,
  explicitWindow?: string,
): Effect.Effect<RunActionResultDto, BadRequestError> =>
  Effect.gen(function* () {
    if (change.completedAt) {
      return yield* new BadRequestError({ message: "this change is completed: its terminal is gone" });
    }
    const roots = yield* configSourcesFor(change);
    const discovery = yield* discoverActionsIn(roots);
    // A key, a path or a bare name. A shipped action's old key (`builtin:brief`) names the copy the
    // server made, or a more specific file that shadows it.
    const match = findAction(discovery, key);
    if (match.kind === "ambiguous") {
      return yield* new BadRequestError({
        message: `"${key}" names several actions: ${match.entries.map((one) => one.key).join(", ")}`,
      });
    }
    if (match.kind === "none") return yield* new BadRequestError({ message: `no such action: ${key}` });
    const found = match.entry;
    if (!found.action.enabled) {
      return yield* new BadRequestError({ message: `"${found.action.label}" is turned off` });
    }
    // Following a workflow the change does not have yet sends the agent looking for nothing: the
    // user attaches one first.
    if (nameOf(found.id) === WORKFLOW_ACTION_ID && !(yield* hasWorkflow(change))) {
      return yield* new BadRequestError({
        message: `"${found.action.label}" needs a workflow: attach one on the change's Workflow tab first`,
      });
    }
    const state = change.state ?? "Implementation";
    if (!offeredIn(found, state)) {
      return yield* new BadRequestError({ message: `"${found.action.label}" is not offered in ${state}` });
    }

    // A repository's own action can name the checkout it came from, whatever its clone is called;
    // any other action's `{checkout}` is the change's directory.
    const checkout =
      found.source === "repository"
        ? roots.bases.repositories.find((base) => base.name === found.sourceLabel)?.dir
        : undefined;
    const template = found.action.body;
    const text = renderActionBody(
      template,
      { ...factsFor(change), ...(checkout === undefined ? {} : { checkout }) },
      found.action.kind === "command" ? "shell" : "text",
    );

    const dir = changeDir(change);
    // An action run should not be blocked by a harness profile file that broke since the pane opened: a
    // window it starts then keeps today's environment, and the warning is logged.
    const harness = yield* userHarnessProfileLaunch(change).pipe(
      Effect.catch((error) =>
        Effect.sync(() => {
          console.error(error.message);
          return undefined;
        }),
      ),
    );
    const harnessEnv = harness?.env;
    // A command for the window you are on, in a change with no window at all, gets a shell to
    // deliver into; a window it already has is what it runs in. Finding the window and opening
    // one are one registry step, so two runs arriving together cannot each open a shell. A prompt
    // for the window you are on needs an agent there, which a fresh shell is not — delivery
    // refuses it — and any other target starts its own window or finds an agent's, so a shell
    // opened for them would be left behind unused.
    if (found.action.target === "active" && found.action.kind === "command") {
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
    const delivery = yield* deliverAction(actionSessions, {
      changeId: change.id,
      changeDir: dir,
      action: found.action,
      text,
      candidates,
      explicitWindow,
      ...(harnessEnv === undefined ? {} : { env: harnessEnv }),
      ...(harness?.key === undefined ? {} : { harness: harness.key }),
    }).pipe(Effect.mapError((failure) => asBadRequest(failure, found.action.label)));

    return {
      kind: found.action.kind,
      submitted: delivery.submitted,
      started: delivery.started,
      window: delivery.window,
    };
  }).pipe(Effect.mapError((failure) => asBadRequest(failure)));

/** Run a change's `onCreate` actions, each once in a window of its own, in discovery order: what a
 * freshly made worktree needs before it is used (its dependencies, say). `checkedOut` names the
 * repository paths whose checkouts were just made: what a checkout run reported, or the one the
 * card retried. They run only when at least one of those is a new worktree, and a repository's own
 * action only when its checkout is one of them — never in a checkout used in place, which is the
 * user's own, nor again in a worktree that was already there. A checkout that failed holds back
 * only its own repository's actions; its retry runs them. An action that is turned off or not
 * offered in the change's phase does not run. Nothing here undoes the change: an action that
 * cannot start is reported by its label, and the others still run. The caller does not wait for
 * the commands themselves — they run in their windows. */
export const runCreateActionsFor = (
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
    const discovery = yield* actionDiscoveryFor(change);
    const state = change.state ?? "Implementation";
    const due = discovery.actions.filter(
      (found) =>
        found.action.onCreate &&
        found.action.enabled &&
        offeredIn(found, state) &&
        (found.source !== "repository" || newRepositories.has(found.sourceLabel ?? "")),
    );
    const failures: ProvisionResult[] = [];
    for (const found of due) {
      const run = yield* Effect.result(runActionFor(change, found.key));
      if (run._tag === "Failure") {
        failures.push({
          integration: "actions",
          ok: false,
          error: `${found.action.label}: ${run.failure.message}`,
        });
      }
    }
    return failures;
  });
