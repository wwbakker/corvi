/**
 * The orchestrator's status, read: the workspace's feedback entries, the changes it started and
 * what their agents are doing, folded by `./model.ts`.
 *
 * The reads are strict, like the power monitor's: a change whose windows could not be read fails
 * the whole status rather than reading as "nobody is working there", because that answer would
 * free a slot that is not free.
 */
import { Effect } from "effect";

import { isFinished } from "@corvi/changes/record";
import { InternalError, type CorviError } from "@corvi/contracts/errors";
import type { FeedbackEntryDto } from "@corvi/contracts/feedback";
import type { OrchestratorStatusDto } from "@corvi/contracts/orchestrator";

import { messageOf } from "../../capabilities/effect/support.ts";
import { readChange } from "../../change/server/index.ts";
import { listFeedback } from "../../feedback/server/store.ts";
import { agentBlockers, agentStates } from "../../power/rule.ts";
import { listSubagentsStrict } from "../../subagents/server/instances.ts";
import { changeOwner, listWindows } from "../../terminals/server/index.ts";
import { settingsOf, type Workspace } from "../../workspace/server/index.ts";
import { nextEdgeOf, START_GRACE_MS, startedEntriesOf, statusFrom, type ChangeObservation } from "./model.ts";
import { forgetChange, noteWorking, startedAtOf } from "./started.ts";

const unreadable =
  (what: string) =>
  (cause: unknown): InternalError =>
    new InternalError({ message: `${what}: ${messageOf(cause)}` });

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
    const title = change.title ?? change.id;
    const startedAt = startedAtOf(changeId, START_GRACE_MS, now);
    if (isFinished(change)) {
      forgetChange(changeId);
      return { changeId, open: false, title, agentWorking: false, agentReported: false };
    }
    const windows = yield* listWindows(changeOwner(change.id)).pipe(
      Effect.mapError(unreadable(`could not read the windows of ${changeId}`)),
    );
    const subagents = yield* listSubagentsStrict(change).pipe(
      Effect.mapError(unreadable(`could not read the subagents of ${changeId}`)),
    );
    const agentWorking = agentBlockers(agentStates(windows, subagents)).length > 0;
    const lastWorkingAt = noteWorking(changeId, agentWorking, cooldownMs, now);
    return {
      changeId,
      open: true,
      title,
      agentWorking,
      // A window's agent that works or wants attention has spoken; so has a subagent that exists.
      agentReported: windows.some((window) => window.working || window.attention) || subagents.length > 0,
      ...(startedAt === undefined ? {} : { startedAt }),
      ...(lastWorkingAt === undefined ? {} : { lastWorkingAt }),
    };
  });

/** One read of the orchestrator: its status, and when that status next changes by the clock
 * alone (a cooldown or a start grace running out), if it does. */
export type OrchestratorReading = {
  readonly status: OrchestratorStatusDto;
  readonly nextEdgeAt?: number;
};

/** The status of `workspace`'s orchestrator from entries already read. */
export const statusOfEntries = (
  workspace: Workspace,
  entries: readonly FeedbackEntryDto[],
  now: number = Date.now(),
): Effect.Effect<OrchestratorStatusDto, InternalError> =>
  Effect.map(readingOfEntries(workspace, entries, now), (reading) => reading.status);

const readingOfEntries = (
  workspace: Workspace,
  entries: readonly FeedbackEntryDto[],
  now: number,
): Effect.Effect<OrchestratorReading, InternalError> =>
  Effect.gen(function* () {
    const settings = settingsOf(workspace);
    const cooldownMs = settings.orchestratorCooldownSeconds * 1000;
    const observed = yield* Effect.forEach(
      startedEntriesOf(entries),
      (entry) => observe(entry.convertedTo, now, cooldownMs),
      {
        concurrency: 4,
      },
    );
    const observations = new Map<string, ChangeObservation>();
    let nextEdgeAt: number | undefined;
    for (const observation of observed) {
      if (observation === undefined) continue;
      observations.set(observation.changeId, observation);
      const edge = nextEdgeOf(observation, now, cooldownMs);
      if (edge !== undefined && (nextEdgeAt === undefined || edge < nextEdgeAt)) nextEdgeAt = edge;
    }
    const status = statusFrom({
      workspace: workspace.id,
      maxActive: settings.orchestratorMaxActive,
      ...(settings.orchestratorMaxOpen === undefined ? {} : { maxOpen: settings.orchestratorMaxOpen }),
      cooldownSeconds: settings.orchestratorCooldownSeconds,
      entries,
      observations,
      now,
    });
    return nextEdgeAt === undefined ? { status } : { status, nextEdgeAt };
  });

/** The orchestrator's status for `workspace`, as it is now. */
export const orchestratorStatus = (workspace: Workspace): Effect.Effect<OrchestratorStatusDto, CorviError> =>
  Effect.map(orchestratorReading(workspace), (reading) => reading.status);

/** The orchestrator's status for `workspace` as it is now, with when the clock alone next
 * changes it. */
export const orchestratorReading = (workspace: Workspace): Effect.Effect<OrchestratorReading, CorviError> =>
  Effect.flatMap(listFeedback(workspace.id), (entries) => readingOfEntries(workspace, entries, Date.now()));
