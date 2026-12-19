/**
 * The orchestrator's status, read: the workspace's feedback entries, the changes it started and
 * what their agents are doing, folded by `./model.ts`.
 *
 * The reads are strict, like the power monitor's: a change whose windows could not be read fails
 * the whole status rather than reading as "nobody is working there", because that answer would
 * free a slot that is not free. The workspace's other changes are read the same way: a change you
 * work on by hand holds a working slot too.
 */
import { Effect } from "effect";

import { isFinished, type Change } from "@corvi/changes/record";
import { InternalError, type CorviError } from "@corvi/contracts/errors";
import type { FeedbackEntryDto } from "@corvi/contracts/feedback";
import type { OrchestratorStatusDto } from "@corvi/contracts/orchestrator";

import { messageOf } from "../../capabilities/effect/support.ts";
import { listChangesStrict, readChange } from "../../change/server/index.ts";
import { listFeedback } from "../../feedback/server/store.ts";
import { agentBlockers, agentStates } from "../../power/rule.ts";
import { listSubagentsStrict } from "../../subagents/server/instances.ts";
import { SubagentPresenceLive } from "../../subagents/server/presence.ts";
import { changeOwner, listWindows } from "../../terminals/server/index.ts";
import { settingsOf, workspaceOf, type Workspace } from "../../workspace/server/index.ts";
import { START_GRACE_MS, startedEntriesOf, statusFrom, type ChangeObservation } from "./model.ts";
import { forgetChange, forgetSightingsExcept, noteWorking, startedAtOf, wasSeenWorking } from "./started.ts";

const unreadable =
  (what: string) =>
  (cause: unknown): InternalError =>
    new InternalError({ message: `${what}: ${messageOf(cause)}` });

/** When this server started: statuses from before it are not known (`./model.ts`'s restart
 * grace), the same origin the subagent views use for "since this process started". */
const serverStartedAt = performance.timeOrigin;

/** What one started change is doing now. A change that is gone has no observation. */
const observe = (
  changeId: string,
  now: number,
  cooldownMs: number,
): Effect.Effect<ChangeObservation | undefined, InternalError> =>
  Effect.gen(function* () {
    const change = yield* readChange(changeId).pipe(
      Effect.mapError(unreadable(`could not read the change ${changeId}`)),
    );
    if (change === null) {
      forgetChange(changeId);
      return undefined;
    }
    return yield* observeChange(change, now, cooldownMs);
  });

/** What one change, read, is doing now. */
const observeChange = (
  change: Change,
  now: number,
  cooldownMs: number,
): Effect.Effect<ChangeObservation, InternalError> =>
  Effect.gen(function* () {
    const changeId = change.id;
    const title = change.title ?? change.id;
    const startedAt = startedAtOf(changeId, START_GRACE_MS, now);
    if (isFinished(change)) {
      forgetChange(changeId);
      return {
        changeId,
        open: false,
        title,
        agentWorking: false,
        agentSilent: false,
        agentSeenWorking: false,
      };
    }
    const windows = yield* listWindows(changeOwner(change.id)).pipe(
      Effect.mapError(unreadable(`could not read the windows of ${changeId}`)),
    );
    const subagents = yield* listSubagentsStrict(change).pipe(
      Effect.provide(SubagentPresenceLive),
      Effect.mapError(unreadable(`could not read the subagents of ${changeId}`)),
    );
    const agentWorking = agentBlockers(agentStates(windows, subagents)).length > 0;
    const lastWorkingAt = noteWorking(changeId, agentWorking, cooldownMs, now);
    return {
      changeId,
      open: true,
      title,
      agentWorking,
      agentSilent: windows.some((window) => window.agent && window.silent === true),
      // Seen working: noted just above when it works now. A subagent that exists was made by one.
      agentSeenWorking: wasSeenWorking(changeId) || subagents.length > 0,
      ...(startedAt === undefined ? {} : { startedAt }),
      ...(lastWorkingAt === undefined ? {} : { lastWorkingAt }),
    };
  });

/** The status of `workspace`'s orchestrator from entries already read. */
export const statusOfEntries = (
  workspace: Workspace,
  entries: readonly FeedbackEntryDto[],
  now: number = Date.now(),
): Effect.Effect<OrchestratorStatusDto, InternalError> =>
  Effect.gen(function* () {
    const settings = settingsOf(workspace);
    const cooldownMs = settings.orchestratorCooldownSeconds * 1000;
    // Listed before the started ones are observed: every change this call notes as working is in
    // it, so forgetting what it does not hold drops only the sightings of changes that are gone.
    const changes = yield* listChangesStrict().pipe(
      Effect.mapError(unreadable("could not list the changes")),
    );
    forgetSightingsExcept(new Set(changes.map((change) => change.id)));
    const observed = yield* Effect.forEach(
      startedEntriesOf(entries),
      (entry) => observe(entry.convertedTo, now, cooldownMs),
      {
        concurrency: 4,
      },
    );
    const observations = new Map<string, ChangeObservation>();
    for (const observation of observed) {
      if (observation !== undefined) observations.set(observation.changeId, observation);
    }
    // The workspace's other open changes: the ones it did not start, which hold a slot while they
    // work. The started ones are left to the reads above, even one that is gone.
    const started = new Set(startedEntriesOf(entries).map((entry) => entry.convertedTo));
    const mine = changes.filter(
      (change) => !started.has(change.id) && workspaceOf(change).id === workspace.id,
    );
    // A finished one holds nothing, and what was remembered of its cooldown can go.
    for (const change of mine) if (isFinished(change)) forgetChange(change.id);
    const others = yield* Effect.forEach(
      mine.filter((change) => !isFinished(change)),
      (change) => observeChange(change, now, cooldownMs),
      { concurrency: 4 },
    );
    return statusFrom({
      workspace: workspace.id,
      maxActive: settings.orchestratorMaxActive,
      ...(settings.orchestratorMaxOpen === undefined ? {} : { maxOpen: settings.orchestratorMaxOpen }),
      cooldownSeconds: settings.orchestratorCooldownSeconds,
      entries,
      observations,
      others,
      now,
      serverStartedAt,
    });
  });

/** The orchestrator's status for `workspace`, as it is now. */
export const orchestratorStatus = (workspace: Workspace): Effect.Effect<OrchestratorStatusDto, CorviError> =>
  Effect.flatMap(listFeedback(workspace.id), (entries) => statusOfEntries(workspace, entries));
