/**
 * Who may start now. Everything that waits, and everything asked for that may wait, is decided one at
 * a time per workspace: what is let in holds its slot from the decision until its window is listed, so
 * two that arrive together cannot both take the last one.
 */
import { Effect, Semaphore } from "effect";

import type { Change } from "@corvi/changes/record";
import { BadRequestError, ConflictError } from "@corvi/contracts/errors";
import type { QueuedInDto, QueuedWorkRefDto } from "@corvi/contracts/pools";
import type { PlacementDto, RunnerTargetDto } from "@corvi/contracts/runners";
import { hasRoom, isStuck, poolOf, type ResolvedPool } from "@corvi/terminals/pools";

import { announce } from "../../capabilities/bus.ts";
import { messageOf } from "../../capabilities/effect/support.ts";
import { changeOwner, ownerKey } from "../../terminals/server/owner.ts";
import { placementFor, refuseBusyHome } from "../../terminals/server/placing.ts";
import { agentRunsAway, refuseAgentAway } from "../../terminals/server/windows.ts";
import { settingsOf, workspaceOf, type Workspace } from "../../workspace/server/index.ts";
import { poolLoad, readLoad, type WorkspaceLoad } from "./load.ts";
import { refKey, waitingIn, type Waiting } from "./waiting.ts";

/** What is being opened now, by workspace. A session opened meanwhile can be counted twice for a
 * moment, never not at all: this is read before the sessions are. */
const opening = new Map<string, Set<PlacementDto>>();

const openingIn = (workspace: Workspace): Set<PlacementDto> => {
  const known = opening.get(workspace.id);
  if (known !== undefined) return known;
  const none = new Set<PlacementDto>();
  opening.set(workspace.id, none);
  return none;
};

/** What is being started or dropped now: no longer waiting, though its record still says so. Added to
 * in the workspace's turn only, so one thing is never both. */
const starting = new Set<string>();

const turns = new Map<string, Semaphore.Semaphore>();

const inTurn = <A, E, R>(workspace: Workspace, decide: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> => {
  let turn = turns.get(workspace.id);
  if (turn === undefined) {
    turn = Semaphore.makeUnsafe(1);
    turns.set(workspace.id, turn);
  }
  return turn.withPermits(1)(decide);
};

/** A target that names exactly this placement. */
export const targetOf = (placement: PlacementDto): RunnerTargetDto => ({
  worker: placement.worker,
  backend: placement.backend,
  ...(placement.container === undefined ? {} : { container: placement.container }),
});

/** Where something would run now, or why it cannot. A selector goes to a worker with a free slot where
 * it has the choice, and stays where the change's checkouts are while something runs there. */
const placed = (
  change: Change,
  wanted: { readonly runner: RunnerTargetDto | undefined; readonly agentOn?: string },
  load: WorkspaceLoad,
  coming: readonly PlacementDto[],
): Effect.Effect<PlacementDto, BadRequestError> =>
  Effect.tryPromise({
    try: async () => {
      const owner = changeOwner(change.id);
      const placement = await placementFor(owner, wanted.runner, {
        staysHome: load.live.has(change.id),
        ...(wanted.agentOn === undefined ? {} : { runsAway: await agentRunsAway(wanted.agentOn) }),
        roomAt: (at) => {
          const pool = poolOf(load.pools, at, load.workers);
          return pool === undefined || hasRoom(pool, poolLoad(load, pool, coming));
        },
      });
      if (wanted.agentOn !== undefined) await refuseAgentAway(placement, wanted.agentOn);
      await refuseBusyHome(change.id, ownerKey(owner), placement);
      return placement;
    },
    catch: (error) => new BadRequestError({ message: messageOf(error) }),
  });

/** One thing that waits, and where it would run now or why it cannot. */
export type Assessed = {
  readonly item: Waiting;
  readonly placement?: PlacementDto;
  readonly pool?: ResolvedPool;
  readonly problem?: string;
};

export type Assessment = {
  readonly load: WorkspaceLoad;
  readonly coming: readonly PlacementDto[];
  /** In the order they start. */
  readonly waiting: readonly Assessed[];
};

/** A workspace's pools and its queue, as they are now. */
export const assess = (workspace: Workspace): Effect.Effect<Assessment, BadRequestError> =>
  Effect.gen(function* () {
    const coming = [...openingIn(workspace)];
    const load = yield* readLoad(workspace).pipe(
      Effect.mapError((error) => new BadRequestError({ message: error.message })),
    );
    const waiting: Assessed[] = [];
    for (const item of yield* waitingIn(workspace)) {
      if (starting.has(refKey(item))) continue;
      const placement = yield* Effect.result(placed(item.owner, item, load, coming));
      if (placement._tag === "Failure") {
        waiting.push({ item, problem: placement.failure.message });
        continue;
      }
      const pool = poolOf(load.pools, placement.success, load.workers);
      waiting.push({ item, placement: placement.success, ...(pool === undefined ? {} : { pool }) });
    }
    return { load, coming, waiting };
  });

/** Whether a pool cannot move by itself, with what is being opened in it counted. */
export const stuckIn = (
  { load, waiting }: Pick<Assessment, "load" | "waiting">,
  pool: ResolvedPool,
  coming: readonly PlacementDto[],
): boolean => isStuck(pool, poolLoad(load, pool, coming), waiting.filter((one) => one.pool === pool).length);

/** Where things stand in a workspace's queue, from one read of it: undefined for what waits in none,
 * and for everything when it cannot be read. */
export const placesInQueue = (
  workspace: Workspace,
): Effect.Effect<(ref: QueuedWorkRefDto) => QueuedInDto | undefined> =>
  assess(workspace).pipe(
    Effect.map((assessment) => (ref: QueuedWorkRefDto): QueuedInDto | undefined => {
      const { waiting, coming } = assessment;
      const mine = waiting.find(({ item }) => refKey(item) === refKey(ref));
      if (mine?.pool === undefined) return undefined;
      const { name } = mine.pool;
      const ahead = waiting.slice(0, waiting.indexOf(mine)).filter(({ pool }) => pool?.name === name);
      return {
        pool: name,
        position: ahead.length + 1,
        ...(stuckIn(assessment, mine.pool, coming) ? { stuck: true } : {}),
      };
    }),
    Effect.orElseSucceed(() => () => undefined),
  );

/**
 * Start something of a change that may wait: `start` when its pool has room and nobody waits there
 * before it, `wait` when not. `start` is handed the placement it was let in on, or nothing where the
 * workspace has no pools: it then finds its own place, as anything that never waits does. Something
 * that cannot run where it was asked to is refused, never queued.
 */
export const admit = <A, E, R, E2, R2>(
  change: Change,
  wanted: { readonly runner: RunnerTargetDto | undefined; readonly agentOn?: string },
  start: (on: RunnerTargetDto | undefined) => Effect.Effect<A, E, R>,
  wait: (queued: QueuedInDto, on: RunnerTargetDto) => Effect.Effect<A, E2, R2>,
): Effect.Effect<A, E | E2 | BadRequestError, R | R2> =>
  Effect.suspend(() => {
    const workspace = workspaceOf(change);
    if (settingsOf(workspace).pools.length === 0) return start(undefined);
    // The slot it was let in on, from the decision until its window is listed.
    let held: PlacementDto | undefined;
    const decide = Effect.gen(function* (): Effect.fn.Return<
      { readonly waits: A } | { readonly on: PlacementDto },
      E2 | BadRequestError,
      R2
    > {
      const { load, coming, waiting } = yield* assess(workspace);
      const placement = yield* placed(change, wanted, load, coming);
      const pool = poolOf(load.pools, placement, load.workers);
      const ahead = waiting.filter((one) => pool !== undefined && one.pool === pool).length;
      if (pool === undefined || (ahead === 0 && hasRoom(pool, poolLoad(load, pool, coming)))) {
        held = { ...placement };
        openingIn(workspace).add(held);
        return { on: held };
      }
      const stuck = isStuck(pool, poolLoad(load, pool, coming), ahead + 1);
      const waits = yield* wait(
        { pool: pool.name, position: ahead + 1, ...(stuck ? { stuck } : {}) },
        targetOf(placement),
      );
      yield* Effect.sync(() => announce("pools"));
      return { waits };
    });
    return Effect.gen(function* () {
      const decided = yield* inTurn(workspace, decide);
      return "waits" in decided ? decided.waits : yield* start(targetOf(decided.on));
    }).pipe(
      // However it ends, a slot is not left taken with nothing in it.
      Effect.ensuring(
        Effect.sync(() => {
          if (held !== undefined) openingIn(workspace).delete(held);
        }),
      ),
    );
  });

/** What the queue lets in now, in order: each with its slot taken, to be started with `startLetIn`.
 * One that cannot run holds nobody up. `skip` leaves out what failed to start a moment ago. */
export const letIn = (
  workspace: Workspace,
  skip: (item: Waiting) => boolean,
): Effect.Effect<
  {
    readonly started: readonly { readonly item: Waiting; readonly placement: PlacementDto }[];
    readonly waiting: readonly Assessed[];
    /** The pools that cannot move by themselves, each with what is next in it. */
    readonly stuck: readonly { readonly pool: string; readonly next: Waiting }[];
  },
  BadRequestError
> =>
  inTurn(
    workspace,
    Effect.gen(function* () {
      const { load, coming, waiting } = yield* assess(workspace);
      const now = [...coming];
      const started: { readonly item: Waiting; readonly placement: PlacementDto }[] = [];
      for (const { item, placement, pool } of waiting) {
        if (placement === undefined || skip(item)) continue;
        if (pool !== undefined && !hasRoom(pool, poolLoad(load, pool, now))) continue;
        const own = { ...placement };
        now.push(own);
        openingIn(workspace).add(own);
        starting.add(refKey(item));
        started.push({ item, placement: own });
      }
      const stuck = load.pools.flatMap((pool) => {
        const next = waiting.find((one) => one.pool === pool);
        return next !== undefined && stuckIn({ load, waiting }, pool, now)
          ? [{ pool: pool.name, next: next.item }]
          : [];
      });
      return { started, waiting, stuck };
    }),
  );

/** Start one that was let in, and give its slot and its place in the queue up when that is done. */
export const startLetIn = <A, E, R>(
  workspace: Workspace,
  one: { readonly item: Waiting; readonly placement: PlacementDto },
  start: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> =>
  start.pipe(
    Effect.ensuring(
      Effect.sync(() => {
        openingIn(workspace).delete(one.placement);
        starting.delete(refKey(one.item));
      }),
    ),
  );

/** Do something with one thing that waits, with nobody else starting or dropping it meanwhile. */
export const withWaiting = <A, E, R>(
  workspace: Workspace,
  ref: QueuedWorkRefDto,
  work: (change: Change) => Effect.Effect<A, E, R>,
): Effect.Effect<A, E | BadRequestError | ConflictError, R> =>
  Effect.suspend(() => {
    const key = refKey(ref);
    let mine = false;
    const claim = Effect.gen(function* () {
      if (starting.has(key)) return yield* new ConflictError({ message: "it is being started now" });
      const waiting = (yield* waitingIn(workspace)).find((item) => refKey(item) === key);
      if (waiting === undefined) return yield* new BadRequestError({ message: "it does not wait any more" });
      mine = true;
      starting.add(key);
      return waiting.owner;
    });
    return inTurn(workspace, claim).pipe(
      Effect.flatMap(work),
      Effect.ensuring(
        Effect.sync(() => {
          if (mine) starting.delete(key);
        }),
      ),
    );
  });
