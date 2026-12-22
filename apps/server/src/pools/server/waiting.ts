/**
 * What waits for a slot, read from the changes themselves: a subagent says so in its own record, and a
 * script's run is an entry of its change's sidecar. So a queue goes where its change goes, and a
 * restart loses nothing.
 */
import { randomUUID } from "node:crypto";
import { Effect, Schema, Semaphore } from "effect";

import { listInstances, mutateRecord } from "@corvi/agents/node";
import { isFinished, type Change } from "@corvi/changes/record";
import { BadRequestError } from "@corvi/contracts/errors";
import type { QueuedWorkRefDto } from "@corvi/contracts/pools";
import { RunnerTarget, type RunnerTargetDto } from "@corvi/contracts/runners";

import { messageOf } from "../../capabilities/effect/support.ts";
import {
  currentDirOf,
  changeDir,
  listChanges,
  readSidecar,
  writeSidecar,
} from "../../change/server/store.ts";
import { workspaceOf, type Workspace } from "../../workspace/server/index.ts";

const RUNS_FILE = "queued-runs.json";

const QueuedRunSchema = Schema.Struct({
  id: Schema.String,
  /** The script's key: its file is read again when it starts, so what runs is what is on disk then. */
  key: Schema.String,
  label: Schema.String,
  /** Where it was asked to run when it was queued: the script's own word, and the request's over it. */
  runner: RunnerTarget,
  queuedAt: Schema.String,
});
export type QueuedRun = typeof QueuedRunSchema.Type;

const RunsFileSchema = Schema.Struct({ runs: Schema.Array(QueuedRunSchema) });

/** One thing that waits, with what placing it needs. */
export type Waiting = QueuedWorkRefDto & {
  readonly owner: Change;
  readonly label: string;
  readonly queuedAt: string;
  readonly runner: RunnerTargetDto | undefined;
  /** The harness, when it is an agent. */
  readonly agentOn?: string;
};

export const refKey = (ref: QueuedWorkRefDto): string => `${ref.kind}\u0000${ref.change}\u0000${ref.id}`;

const runsOf = (changeId: string): Effect.Effect<readonly QueuedRun[]> =>
  readSidecar(changeId, RUNS_FILE).pipe(
    Effect.map((text) => {
      if (text === "") return [];
      try {
        return Schema.decodeUnknownSync(RunsFileSchema)(JSON.parse(text)).runs;
      } catch (error) {
        console.error(`${changeId}: its queued runs could not be read: ${messageOf(error)}`);
        return [];
      }
    }),
  );

/** One writer of the runs files at a time, so two requests cannot lose each other's entry. */
const writing = Semaphore.makeUnsafe(1);

const changeRuns = <A>(
  changeId: string,
  change: (runs: readonly QueuedRun[]) => { readonly runs: readonly QueuedRun[]; readonly result: A },
): Effect.Effect<A, BadRequestError> =>
  writing.withPermits(1)(
    Effect.gen(function* () {
      const before = yield* runsOf(changeId);
      const { runs, result } = change(before);
      if (runs !== before)
        yield* writeSidecar(changeId, RUNS_FILE, `${JSON.stringify({ runs }, null, 2)}\n`, {
          atomic: true,
        }).pipe(Effect.mapError((error) => new BadRequestError({ message: error.message })));
      return result;
    }),
  );

export const queueRun = (
  change: Change,
  run: { readonly key: string; readonly label: string; readonly runner: RunnerTargetDto },
): Effect.Effect<QueuedRun, BadRequestError> =>
  changeRuns(change.id, (runs) => {
    const queued = { ...run, id: randomUUID(), queuedAt: new Date().toISOString() };
    return { runs: [...runs, queued], result: queued };
  });

/** Take a run out of the queue, for the one caller that gets it to start or drop. */
export const takeRun = (
  changeId: string,
  id: string,
): Effect.Effect<QueuedRun | undefined, BadRequestError> =>
  changeRuns(changeId, (runs) => {
    const taken = runs.find((run) => run.id === id);
    return { runs: taken === undefined ? runs : runs.filter((run) => run !== taken), result: taken };
  });

/** Put back a run that was taken and did not start; its time keeps its place. */
export const putRunBack = (changeId: string, run: QueuedRun): Effect.Effect<void, BadRequestError> =>
  changeRuns(changeId, (runs) => ({ runs: [...runs, run], result: undefined }));

/** A change that is over starts nothing more: what waited is forgotten, so a reopened change does not
 * start it either. */
export const forgetWaiting = (changeId: string): Effect.Effect<void> =>
  Effect.gen(function* () {
    const dir = yield* currentDirOf(changeId);
    if (dir === null) return;
    yield* changeRuns(changeId, (runs) => ({ runs: runs.length === 0 ? runs : [], result: undefined })).pipe(
      Effect.catch((error) => Effect.sync(() => console.error(error.message))),
    );
    for (const record of yield* listInstances(dir)) {
      if (record.queuedAt === undefined) continue;
      yield* mutateRecord(dir, record.id, (current) => ({
        write: true,
        record: { ...current, queuedAt: undefined },
        result: undefined,
      })).pipe(Effect.catch((error) => Effect.sync(() => console.error(error.message))));
    }
  });

/** Everything of a workspace that waits, the longest first. */
export const waitingIn = (workspace: Workspace): Effect.Effect<readonly Waiting[]> =>
  Effect.gen(function* () {
    const waiting: Waiting[] = [];
    for (const change of yield* listChanges()) {
      if (isFinished(change) || workspaceOf(change).id !== workspace.id) continue;
      for (const record of yield* listInstances(changeDir(change)))
        if (record.queuedAt !== undefined)
          waiting.push({
            kind: "subagent",
            change: change.id,
            id: record.id,
            owner: change,
            label: record.label,
            queuedAt: record.queuedAt,
            runner: record.runner,
            agentOn: record.harness,
          });
      for (const run of yield* runsOf(change.id))
        waiting.push({
          kind: "script",
          change: change.id,
          id: run.id,
          owner: change,
          label: run.label,
          queuedAt: run.queuedAt,
          runner: run.runner,
        });
    }
    return waiting.sort((a, b) => a.queuedAt.localeCompare(b.queuedAt));
  });
