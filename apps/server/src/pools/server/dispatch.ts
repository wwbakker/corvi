/**
 * Starting what waits: every couple of seconds, what the pools now have room for. A pass reads no session
 * while nothing waits.
 */
import { readPairing } from "@corvi/workers/node/remote";
import { Effect, Schedule, type Scope } from "effect";

import { BadRequestError, InternalError, type CorviError } from "@corvi/contracts/errors";
import type { MachinesResponseDto } from "@corvi/contracts/machines";
import type { QueuedWorkDto, QueuedWorkRefDto } from "@corvi/contracts/pools";
import type { RunnerTargetDto } from "@corvi/contracts/runners";
import { poolsOpenTo, referenceTo } from "@corvi/terminals/machines";
import { remoteWorkers } from "@corvi/terminals/node/workers";
import { targetOf } from "@corvi/terminals/placement";

import { announce } from "../../capabilities/bus.ts";
import { messageOf } from "../../capabilities/effect/support.ts";
import { runtimeConfig } from "../../capabilities/runtime.ts";
import { recordEvent } from "../../event-log/server/record.ts";
import { keepMachinePools } from "../../machines/server/settings.ts";
import { runScriptFor } from "../../scripts-and-prompts/server/run.ts";
import { closeSubagent, openSubagent, startQueuedSubagent } from "../../subagents/server/instances.ts";
import { SubagentPresence, SubagentPresenceLive } from "../../subagents/server/presence.ts";
import { workerInfos } from "../../terminals/server/workerInfos.ts";
import { settingsOf, workspaces } from "../../workspace/server/index.ts";
import {
  assess,
  letIn,
  ownHeld,
  startLetIn,
  stuckIn,
  waitingIn,
  whileCounting,
  withWaiting,
  type Assessed,
  type Assessment,
} from "./admit.ts";
import {
  heldElsewhere,
  heldOnMachine,
  poolLoad,
  poolsOfMachine,
  type CountedPool,
  type ServerLoad,
} from "./load.ts";
import { agreeOnPools, notShared, sharesAny } from "./sharing.ts";
import { putRunBack, refKey, takeRun, waitingHere, type Waiting } from "./waiting.ts";

/** How long a subagent whose start failed is left before it is tried again. */
const RETRY_MS = 30_000;

/** The starts that failed, by what waits: why and when, and which wait it was. */
const failed = new Map<
  string,
  { readonly at: number; readonly message: string; readonly queuedAt: string }
>();

const failureOf = (item: Waiting): { readonly at: number; readonly message: string } | undefined => {
  const failure = failed.get(refKey(item));
  // One that was opened or closed meanwhile and waits again has not failed yet.
  return failure?.queuedAt === item.queuedAt ? failure : undefined;
};

const failedLately = (item: Waiting): boolean => Date.now() - (failureOf(item)?.at ?? 0) < RETRY_MS;

/** How one kind of queued thing is started. A test gives its own. */
export type Starters = {
  readonly subagent: (
    item: Waiting,
    on: RunnerTargetDto,
  ) => Effect.Effect<void, { readonly message: string }, SubagentPresence>;
};

const REAL: Starters = {
  subagent: (item, on) => startQueuedSubagent(item.owner, item.id, on),
};

/** Start one that was let in. A subagent that does not start keeps its place and its reason; a run is
 * out of the queue before it opens, so it can never run twice, and its failure is an event. */
const start = (
  item: Waiting,
  on: RunnerTargetDto,
  starters: Starters,
): Effect.Effect<void, never, SubagentPresence> =>
  Effect.gen(function* () {
    const keeps = (message: string): void =>
      void failed.set(refKey(item), { at: Date.now(), message, queuedAt: item.queuedAt });
    if (item.kind === "subagent") {
      const started = yield* Effect.result(starters.subagent(item, on));
      if (started._tag === "Success") failed.delete(refKey(item));
      else keeps(started.failure.message);
      return;
    }
    const taken = yield* Effect.result(takeRun(item.change, item.id));
    if (taken._tag === "Failure") return keeps(taken.failure.message);
    const run = taken.success;
    if (run === undefined) return;
    const started = yield* Effect.result(runScriptFor(item.owner, run.key, undefined, on));
    if (started._tag === "Failure")
      recordEvent({
        kind: "work.failed",
        change: item.change,
        title: `Script "${run.label}" could not start`,
        detail: started.failure.message,
      });
  });

/** The problems last seen, so that a page is told of a new one. */
let problemsSeen = "[]";

const problemOf = ({ item, problem }: Assessed): string | undefined => problem ?? failureOf(item)?.message;

/** What was next in each pool when it was said to be stuck. An agent that awaits again works for a
 * moment in between, so a pool is said to be stuck once for each thing that is next. */
const stuckSaid = new Map<string, string>();

const sayStuck = (stuck: readonly { readonly pool: CountedPool; readonly next: Waiting }[]): void => {
  for (const { pool, next } of stuck) {
    const key = `${refKey(next)}\u0000${next.queuedAt}`;
    if (stuckSaid.get(pool.reference) === key) continue;
    stuckSaid.set(pool.reference, key);
    recordEvent({
      kind: "pool.stuck",
      change: next.change,
      title: `The pool "${pool.label}" cannot move by itself`,
      detail: `Every place in it is taken and nothing in it works, while "${next.label}" waits. Start it now on the Machines page, close a session, or raise the limit.`,
    });
    announce("pools");
  }
};

/** One look at the queue. Lets in all that may start, and answers the starting of them, for the caller to
 * wait for or not. */
export const dispatch = (
  starters: Starters = REAL,
): Effect.Effect<Effect.Effect<void, never, SubagentPresence>, BadRequestError> =>
  Effect.gen(function* () {
    if ((yield* waitingHere).length === 0) {
      problemsSeen = "[]";
      stuckSaid.clear();
      return Effect.void;
    }
    const { started, waiting, stuck } = yield* letIn(failedLately);
    yield* Effect.sync(() => sayStuck(stuck));
    const problems = JSON.stringify(waiting.map((one) => [refKey(one.item), problemOf(one)]));
    if (problemsSeen !== problems) {
      problemsSeen = problems;
      yield* Effect.sync(() => announce("pools"));
    }
    return Effect.forEach(
      started,
      (one) =>
        Effect.andThen(
          startLetIn(one, start(one.item, targetOf(one.placement), starters)),
          Effect.sync(() => announce("pools")),
        ),
      { concurrency: "unbounded", discard: true },
    );
  });

/** What the last look failed on, so that a lasting failure is logged once. */
let said: string | undefined;

/** The starts run on beside the loop, in its scope: one that takes long (a container to build) holds up
 * nothing but its own slot. */
const look: Effect.Effect<void, never, Scope.Scope> = Effect.suspend(() => dispatch()).pipe(
  Effect.flatMap((starts) => Effect.forkScoped(Effect.provide(starts, SubagentPresenceLive))),
  Effect.andThen(
    Effect.sync(() => {
      said = undefined;
    }),
  ),
  Effect.asVoid,
  Effect.catch((error) =>
    Effect.sync(() => {
      if (said === error.message) return;
      said = error.message;
      console.error(`nothing that waits could be started: ${error.message}`);
    }),
  ),
  Effect.catchDefect((defect) => Effect.sync(() => console.error("a look at the queue failed:", defect))),
);

/** What other Corvis held at the last look, to tell a page of a change. */
let elsewhereSeen = "[]";

/** Have the machines that more than one Corvi uses and this server say the same of their pools, and each
 * know what the other holds. Nothing is read while there is no such machine. */
export const sharePoolsNow: Effect.Effect<void> = Effect.gen(function* () {
  if (!sharesAny(remoteWorkers().map(({ id }) => id))) return;
  const others = yield* whileCounting(
    Effect.flatMap(ownHeld, ({ load, coming }) =>
      agreeOnPools(load.workers, (machine) => heldOnMachine(load, machine, coming), keepMachinePools),
    ),
  );
  const seen = JSON.stringify([...others]);
  if (seen === elsewhereSeen) return;
  elsewhereSeen = seen;
  announce("pools");
}).pipe(
  Effect.catch((error) =>
    Effect.sync(() => console.error(`the machines' pools could not be shared: ${error.message}`)),
  ),
);

export const sharedPoolsLoop: Effect.Effect<void> = sharePoolsNow.pipe(
  Effect.repeat(Schedule.spaced("5 seconds")),
  Effect.asVoid,
);

export const queueLoop: Effect.Effect<void> = look.pipe(
  Effect.repeat(Schedule.spaced("2 seconds")),
  Effect.scoped,
  Effect.asVoid,
);

const shown = (one: Assessed): QueuedWorkDto => {
  const problem = problemOf(one);
  const { kind, id, change, label, queuedAt } = one.item;
  return { kind, id, change, label, queuedAt, ...(problem === undefined ? {} : { problem }) };
};

/** The workspaces of this server that may use each pool, by the pool's reference. */
const openTo = ({ machines, workers }: Pick<ServerLoad, "machines" | "workers">): Map<string, string[]> => {
  const open = new Map<string, string[]>();
  for (const workspace of workspaces()) {
    if (workspace.remote !== undefined) continue;
    for (const one of poolsOpenTo(settingsOf(workspace).runsOn, workers, machines))
      open.set(referenceTo(one), [...(open.get(referenceTo(one)) ?? []), workspace.id]);
  }
  return open;
};

/** This server's machines, each with its pools: what holds their slots, and what waits. Sessions that
 * cannot be read are a problem said beside machines that can still be shown. */
export const machinesNow: Effect.Effect<MachinesResponseDto, InternalError> = Effect.gen(function* () {
  const read = yield* Effect.result(assess);
  const assessment: Assessment =
    read._tag === "Success"
      ? read.success
      : {
          load: {
            machines: runtimeConfig().machines,
            workers: yield* Effect.tryPromise({
              try: () => workerInfos(),
              catch: (error) => new InternalError({ message: messageOf(error) }),
            }),
            holders: [],
            elsewhere: new Map(),
          },
          coming: [],
          waiting: [],
        };
  const { load, coming, waiting } = assessment;
  const open = openTo(load);
  const worksFor = readPairing()?.url;
  return {
    ...(worksFor === undefined ? {} : { worksFor }),
    machines: load.workers.map((machine) => ({
      ...machine,
      differences: [...machine.differences, ...[notShared(machine.id)].filter((one) => one !== undefined)],
      pools: poolsOfMachine(load, machine).map((one) => ({
        name: one.pool.name,
        reference: one.reference,
        ...(one.pool.active === undefined ? {} : { activeLimit: one.pool.active }),
        ...(one.pool.total === undefined ? {} : { totalLimit: one.pool.total }),
        workspaces: open.get(one.reference) ?? [],
        ...poolLoad(load, one, coming),
        ...(heldElsewhere(load, one).total === 0 ? {} : { elsewhere: heldElsewhere(load, one) }),
        sessions: load.holders.flatMap((holder) => (holder.pool === one.reference ? [holder.dto] : [])),
        queue: waitingIn(assessment, one).map(shown),
        stuck: stuckIn(assessment, one, coming),
      })),
    })),
    unplaced: waiting.filter((one) => one.pool === undefined).map(shown),
    ...(read._tag === "Failure" ? { problem: read.failure.message } : {}),
  };
});

const gone = (): BadRequestError => new BadRequestError({ message: "it does not wait any more" });

const settled = (ref: QueuedWorkRefDto): Effect.Effect<void> =>
  Effect.sync(() => {
    failed.delete(refKey(ref));
    announce("pools");
  });

/** Start something now, whatever its pool holds: what a person asks for never waits. */
export const startNow = (ref: QueuedWorkRefDto): Effect.Effect<void, CorviError, SubagentPresence> =>
  withWaiting(ref, (change) =>
    Effect.gen(function* () {
      if (ref.kind === "subagent") return yield* Effect.asVoid(openSubagent(change, ref.id));
      const run = yield* takeRun(change.id, ref.id);
      if (run === undefined) return yield* gone();
      // It did not start, so it still waits.
      yield* runScriptFor(change, run.key, undefined, run.runner).pipe(
        Effect.tapError(() => putRunBack(change.id, run)),
      );
    }),
  ).pipe(Effect.andThen(settled(ref)));

/** Take something out of the queue. A subagent stays, closed, with its message still to deliver:
 * opening it, or sending it another, starts it. */
export const drop = (ref: QueuedWorkRefDto): Effect.Effect<void, CorviError, SubagentPresence> =>
  withWaiting(ref, (change) =>
    Effect.gen(function* () {
      if (ref.kind === "subagent") return yield* Effect.asVoid(closeSubagent(change, ref.id));
      if ((yield* takeRun(change.id, ref.id)) === undefined) return yield* gone();
    }),
  ).pipe(Effect.andThen(settled(ref)));
