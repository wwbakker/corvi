/**
 * Starting what waits: every couple of seconds, for each workspace of this server, what its pools now
 * have room for. A pass reads no session while nothing waits.
 */
import { Effect, Schedule, type Scope } from "effect";

import { BadRequestError, type CorviError } from "@corvi/contracts/errors";
import type { PoolsResponseDto, QueuedWorkDto, QueuedWorkRefDto } from "@corvi/contracts/pools";
import type { RunnerTargetDto } from "@corvi/contracts/runners";

import { announce } from "../../capabilities/bus.ts";
import { recordEvent } from "../../event-log/server/record.ts";
import { runScriptFor } from "../../scripts-and-prompts/server/run.ts";
import { closeSubagent, openSubagent, startQueuedSubagent } from "../../subagents/server/instances.ts";
import { SubagentPresence, SubagentPresenceLive } from "../../subagents/server/presence.ts";
import { workspaces, type Workspace } from "../../workspace/server/index.ts";
import { assess, letIn, startLetIn, stuckIn, targetOf, withWaiting, type Assessed } from "./admit.ts";
import { poolLoad } from "./load.ts";
import { putRunBack, refKey, takeRun, waitingIn, type Waiting } from "./waiting.ts";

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

/** The problems last seen, by workspace, so that a page is told of a new one. */
const problemsSeen = new Map<string, string>();

const problemOf = ({ item, problem }: Assessed): string | undefined => problem ?? failureOf(item)?.message;

/** What was next in each pool when it was said to be stuck, by workspace. An agent that awaits again
 * works for a moment in between, so a pool is said to be stuck once for each thing that is next. */
const stuckSaid = new Map<string, Map<string, string>>();

const sayStuck = (
  workspace: Workspace,
  stuck: readonly { readonly pool: string; readonly next: Waiting }[],
): void => {
  const said = stuckSaid.get(workspace.id) ?? new Map<string, string>();
  stuckSaid.set(workspace.id, said);
  for (const { pool, next } of stuck) {
    const key = `${refKey(next)}\u0000${next.queuedAt}`;
    if (said.get(pool) === key) continue;
    said.set(pool, key);
    recordEvent({
      kind: "pool.stuck",
      change: next.change,
      title: `The worker pool "${pool}" cannot move by itself`,
      detail: `Every place in it is taken and nothing in it works, while "${next.label}" waits. Start it now on the Workers page, close a session, or raise the limit.`,
    });
    announce("pools");
  }
};

/** One look at a workspace's queue. Lets in all that may start, and answers the starting of them, for
 * the caller to wait for or not. */
export const dispatchIn = (
  workspace: Workspace,
  starters: Starters = REAL,
): Effect.Effect<Effect.Effect<void, never, SubagentPresence>, BadRequestError> =>
  Effect.gen(function* () {
    if ((yield* waitingIn(workspace)).length === 0) {
      problemsSeen.delete(workspace.id);
      stuckSaid.delete(workspace.id);
      return Effect.void;
    }
    const { started, waiting, stuck } = yield* letIn(workspace, failedLately);
    yield* Effect.sync(() => sayStuck(workspace, stuck));
    const problems = JSON.stringify(waiting.map((one) => [refKey(one.item), problemOf(one)]));
    if (problemsSeen.get(workspace.id) !== problems) {
      problemsSeen.set(workspace.id, problems);
      yield* Effect.sync(() => announce("pools"));
    }
    return Effect.forEach(
      started,
      (one) =>
        Effect.andThen(
          startLetIn(workspace, one, start(one.item, targetOf(one.placement), starters)),
          Effect.sync(() => announce("pools")),
        ),
      { concurrency: "unbounded", discard: true },
    );
  });

/** What each workspace's last look failed on, so that a lasting failure is logged once. */
const said = new Map<string, string>();

/** The starts run on beside the loop, in its scope: one that takes long (a container to build) holds up
 * nothing but its own slot. */
const look = (workspace: Workspace): Effect.Effect<void, never, Scope.Scope> =>
  dispatchIn(workspace).pipe(
    Effect.flatMap((starts) => Effect.forkScoped(Effect.provide(starts, SubagentPresenceLive))),
    Effect.andThen(Effect.sync(() => said.delete(workspace.id))),
    Effect.asVoid,
    Effect.catch((error) =>
      Effect.sync(() => {
        if (said.get(workspace.id) === error.message) return;
        said.set(workspace.id, error.message);
        console.error(`${workspace.id}: nothing that waits could be started: ${error.message}`);
      }),
    ),
    Effect.catchDefect((defect) => Effect.sync(() => console.error("a look at the queue failed:", defect))),
  );

export const queueLoop: Effect.Effect<void> = Effect.suspend(() =>
  Effect.forEach(
    workspaces().filter((workspace) => workspace.remote === undefined),
    look,
    { discard: true },
  ),
).pipe(Effect.repeat(Schedule.spaced("2 seconds")), Effect.scoped, Effect.asVoid);

const shown = (one: Assessed): QueuedWorkDto => {
  const problem = problemOf(one);
  const { kind, id, change, label, queuedAt } = one.item;
  return { kind, id, change, label, queuedAt, ...(problem === undefined ? {} : { problem }) };
};

/** A workspace's pools: what holds their slots, and what waits. */
export const poolsOf = (workspace: Workspace): Effect.Effect<PoolsResponseDto, BadRequestError> =>
  Effect.gen(function* () {
    const assessment = yield* assess(workspace);
    const { load, coming, waiting } = assessment;
    return {
      workspace: workspace.id,
      pools: load.pools.map((pool) => {
        const { active, total } = poolLoad(load, pool, coming);
        return {
          name: pool.name,
          target: pool.target,
          activeLimit: pool.active,
          totalLimit: pool.total,
          active,
          total,
          sessions: load.holders.flatMap((holder) => (holder.pool === pool.name ? [holder.dto] : [])),
          queue: waiting.filter((one) => one.pool === pool).map(shown),
          stuck: stuckIn(assessment, pool, coming),
        };
      }),
      unplaced: waiting.filter((one) => one.pool === undefined).map(shown),
    };
  });

const gone = (): BadRequestError => new BadRequestError({ message: "it does not wait any more" });

const settled = (ref: QueuedWorkRefDto): Effect.Effect<void> =>
  Effect.sync(() => {
    failed.delete(refKey(ref));
    announce("pools");
  });

/** Start something now, whatever its pool holds: what a person asks for never waits. */
export const startNow = (
  workspace: Workspace,
  ref: QueuedWorkRefDto,
): Effect.Effect<void, CorviError, SubagentPresence> =>
  withWaiting(workspace, ref, (change) =>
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
export const drop = (
  workspace: Workspace,
  ref: QueuedWorkRefDto,
): Effect.Effect<void, CorviError, SubagentPresence> =>
  withWaiting(workspace, ref, (change) =>
    Effect.gen(function* () {
      if (ref.kind === "subagent") return yield* Effect.asVoid(closeSubagent(change, ref.id));
      if ((yield* takeRun(change.id, ref.id)) === undefined) return yield* gone();
    }),
  ).pipe(Effect.andThen(settled(ref)));
