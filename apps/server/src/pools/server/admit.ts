/**
 * Who may start now. Everything that waits, and everything asked for that may wait, is decided one at
 * a time for the whole server, as a pool counts every workspace: what is let in holds its slot from the
 * decision until its window is listed, so two that arrive together cannot both take the last one.
 */
import { Effect, Semaphore } from "effect";

import type { Change } from "@corvi/changes/record";
import { BadRequestError, ConflictError } from "@corvi/contracts/errors";
import type { QueuedInDto, QueuedWorkRefDto } from "@corvi/contracts/pools";
import type { PlacementDto, RunnerTargetDto } from "@corvi/contracts/runners";
import { cannotMove, hasLimits, hasRoomFor } from "@corvi/terminals/machines";
import { targetOf } from "@corvi/terminals/placement";

import { announce } from "../../capabilities/bus.ts";
import { messageOf } from "../../capabilities/effect/support.ts";
import { runtimeConfig } from "../../capabilities/runtime.ts";
import { changeOwner, ownerKey } from "../../terminals/server/owner.ts";
import { placementFor, PlacementRefused, refuseBusyHome } from "../../terminals/server/placing.ts";
import { refuseAgentAway } from "../../terminals/server/windows.ts";
import { heldOnMachine, poolAt, poolLoad, readLoad, type CountedPool, type ServerLoad } from "./load.ts";
import { heldByOthers, takePlace } from "./sharing.ts";
import { refKey, waitingHere, type Waiting } from "./waiting.ts";

/** What is being opened now. A session opened meanwhile can be counted twice for a moment, never not at
 * all: this is read before the sessions are. */
const opening = new Set<PlacementDto>();

/** What is being started or dropped now: no longer waiting, though its record still says so. Added to
 * in the turn only, so one thing is never both. */
const starting = new Set<string>();

const turn = Semaphore.makeUnsafe(1);

/** One at a time from counting what is held here to saying it to the machines, and from taking a place
 * there to knowing it here: a count from before a place was taken would give that place away again. */
const counting = Semaphore.makeUnsafe(1);
export const whileCounting: <A, E, R>(work: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R> =
  counting.withPermits(1);

/** A machine that something would run on, were it not away. */
type Away = { readonly away: Pick<PlacementDto, "worker" | "pool">; readonly problem: string };

/** Where something would run now, or why it cannot. */
const placed = (
  change: Change,
  wanted: { readonly runner: RunnerTargetDto | undefined; readonly agentOn?: string },
): Effect.Effect<PlacementDto | Away, BadRequestError> =>
  Effect.tryPromise({
    try: async () => {
      const owner = changeOwner(change.id);
      const placement = await placementFor(owner, wanted.runner).catch((error: unknown): Away => {
        if (!(error instanceof PlacementRefused) || error.away === undefined) throw error;
        return { away: error.away, problem: error.refusal.message };
      });
      // Asked of a machine that is away too: an agent that can never run there does not wait for it.
      const { worker } = "away" in placement ? placement.away : placement;
      if (wanted.agentOn !== undefined) await refuseAgentAway(worker, wanted.agentOn);
      if ("away" in placement) return placement;
      await refuseBusyHome(change.id, ownerKey(owner), placement);
      return placement;
    },
    catch: (error) => new BadRequestError({ message: messageOf(error) }),
  });

/** One thing that waits, and where it would run now or why it cannot. One whose machine is away waits in
 * its pool with a problem, and no placement. */
export type Assessed = {
  readonly item: Waiting;
  readonly placement?: PlacementDto;
  readonly pool?: CountedPool;
  readonly problem?: string;
};

export type Assessment = {
  readonly load: ServerLoad;
  readonly coming: readonly PlacementDto[];
  /** In the order they start. */
  readonly waiting: readonly Assessed[];
};

/** What this server's sessions hold now, with what is being opened. */
export const ownHeld: Effect.Effect<Pick<Assessment, "load" | "coming">, BadRequestError> = Effect.gen(
  function* () {
    const coming = [...opening];
    const load = yield* readLoad.pipe(
      Effect.mapError((error) => new BadRequestError({ message: error.message })),
    );
    return { load, coming };
  },
);

/** The pools and the queue, as they are now. */
export const assess: Effect.Effect<Assessment, BadRequestError> = Effect.gen(function* () {
  const { load, coming } = yield* whileCounting(
    Effect.gen(function* () {
      const { load: own, coming } = yield* ownHeld;
      const elsewhere = yield* heldByOthers(own.workers, (machine) => heldOnMachine(own, machine, coming));
      return { load: { ...own, elsewhere }, coming };
    }),
  );
  const waiting: Assessed[] = [];
  for (const item of yield* waitingHere) {
    if (starting.has(refKey(item))) continue;
    const at = yield* Effect.result(placed(item.owner, item));
    waiting.push(
      at._tag === "Failure"
        ? { item, problem: at.failure.message }
        : "away" in at.success
          ? { item, pool: poolAt(load, at.success.away), problem: at.success.problem }
          : { item, placement: at.success, pool: poolAt(load, at.success) },
    );
  }
  return { load, coming, waiting };
});

/** Take the place on the machine itself, where another Corvi may take one at the same moment, and hold it
 * here: `holds` is given what is in `opening` from then on. Answers whether there was one. */
const taken = (
  load: ServerLoad,
  placement: PlacementDto,
  coming: readonly PlacementDto[],
  holds: (own: PlacementDto) => void,
): Effect.Effect<boolean> => {
  const { machine, pool } = poolAt(load, placement);
  return whileCounting(
    Effect.map(takePlace(placement.worker, pool.name, heldOnMachine(load, machine, coming)), (given) => {
      if (!given) return false;
      const own = { ...placement };
      opening.add(own);
      holds(own);
      return true;
    }),
  );
};

/** What waits in a pool. */
export const waitingIn = (
  { waiting }: Pick<Assessment, "waiting">,
  { reference }: Pick<CountedPool, "reference">,
): readonly Assessed[] => waiting.filter(({ pool }) => pool?.reference === reference);

/** Whether a pool cannot move by itself, with what is being opened in it counted. What waits for its
 * machine to be back is not held up by the pool. */
export const stuckIn = (
  assessment: Pick<Assessment, "load" | "waiting">,
  pool: CountedPool,
  coming: readonly PlacementDto[],
): boolean =>
  cannotMove(
    pool.pool,
    poolLoad(assessment.load, pool, coming),
    waitingIn(assessment, pool).filter(({ placement }) => placement !== undefined).length,
  );

/** Where things stand in the queue, from one read of it: undefined for what waits in no pool, and for
 * everything when it cannot be read. */
export const placesInQueue: Effect.Effect<(ref: QueuedWorkRefDto) => QueuedInDto | undefined> = assess.pipe(
  Effect.map((assessment) => (ref: QueuedWorkRefDto): QueuedInDto | undefined => {
    const mine = assessment.waiting.find(({ item }) => refKey(item) === refKey(ref));
    if (mine?.pool === undefined) return undefined;
    return {
      pool: mine.pool.label,
      position: waitingIn(assessment, mine.pool).indexOf(mine) + 1,
      ...(mine.problem !== undefined
        ? { problem: mine.problem }
        : stuckIn(assessment, mine.pool, assessment.coming)
          ? { stuck: true }
          : {}),
    };
  }),
  Effect.orElseSucceed(() => () => undefined),
);

/**
 * Start something of a change that may wait: `start` when its pool has room and nobody waits there
 * before it, `wait` when not, or when its machine is away. `start` is handed the placement it was let in
 * on, or nothing where no pool has a limit: it then finds its own place, as anything that never waits
 * does. `wait` is handed the placement it waits for, or nothing while the machine is away. Something that
 * cannot run where it was asked to is refused, never queued.
 */
export const admit = <A, E, R, E2, R2>(
  change: Change,
  wanted: { readonly runner: RunnerTargetDto | undefined; readonly agentOn?: string },
  start: (on: RunnerTargetDto | undefined) => Effect.Effect<A, E, R>,
  wait: (queued: QueuedInDto, on: RunnerTargetDto | undefined) => Effect.Effect<A, E2, R2>,
): Effect.Effect<A, E | E2 | BadRequestError, R | R2> =>
  Effect.gen(function* () {
    if (!hasLimits(runtimeConfig().machines)) {
      const at = yield* placed(change, wanted);
      if (!("away" in at)) return yield* start(undefined);
    }
    // The slot it was let in on, from the decision until its window is listed.
    let held: PlacementDto | undefined;
    const decide = Effect.gen(function* (): Effect.fn.Return<
      { readonly waits: A } | { readonly on: PlacementDto },
      E2 | BadRequestError,
      R2
    > {
      const assessment = yield* assess;
      const { load, coming } = assessment;
      const at = yield* placed(change, wanted);
      const away = "away" in at ? at : undefined;
      const placement = "away" in at ? undefined : at;
      const pool = poolAt(load, "away" in at ? at.away : at);
      const ahead = waitingIn(assessment, pool).length;
      const holds = poolLoad(load, pool, coming);
      if (
        placement !== undefined &&
        ahead === 0 &&
        hasRoomFor(pool.pool, holds) &&
        (yield* taken(load, placement, coming, (own) => (held = own)))
      )
        return { on: placement };
      const waits = yield* wait(
        {
          pool: pool.label,
          position: ahead + 1,
          ...(away !== undefined
            ? { problem: away.problem }
            : cannotMove(pool.pool, holds, ahead + 1)
              ? { stuck: true }
              : {}),
        },
        placement === undefined ? undefined : targetOf(placement),
      );
      yield* Effect.sync(() => announce("pools"));
      return { waits };
    });
    return yield* Effect.gen(function* () {
      const decided = yield* turn.withPermits(1)(decide);
      return "waits" in decided ? decided.waits : yield* start(targetOf(decided.on));
    }).pipe(
      // However it ends, a slot is not left taken with nothing in it.
      Effect.ensuring(
        Effect.sync(() => {
          if (held !== undefined) opening.delete(held);
        }),
      ),
    );
  });

/** What the queue lets in now, in order: each with its slot taken, to be started with `startLetIn`.
 * One that cannot run holds nobody up. `skip` leaves out what failed to start a moment ago. */
export const letIn = (
  skip: (item: Waiting) => boolean,
): Effect.Effect<
  {
    readonly started: readonly { readonly item: Waiting; readonly placement: PlacementDto }[];
    readonly waiting: readonly Assessed[];
    /** The pools that cannot move by themselves, each with what is next in it. */
    readonly stuck: readonly { readonly pool: CountedPool; readonly next: Waiting }[];
  },
  BadRequestError
> =>
  turn.withPermits(1)(
    Effect.gen(function* () {
      const { load, coming, waiting } = yield* assess;
      const now = [...coming];
      const started: { readonly item: Waiting; readonly placement: PlacementDto }[] = [];
      for (const { item, placement, pool } of waiting) {
        if (placement === undefined || pool === undefined || skip(item)) continue;
        if (!hasRoomFor(pool.pool, poolLoad(load, pool, now))) continue;
        yield* taken(load, placement, now, (own) => {
          now.push(own);
          starting.add(refKey(item));
          started.push({ item, placement: own });
        });
      }
      const next = new Map<string, { readonly pool: CountedPool; readonly item: Waiting }>();
      for (const { item, pool, placement } of waiting)
        if (pool !== undefined && placement !== undefined && !next.has(pool.reference))
          next.set(pool.reference, { pool, item });
      const stuck = [...next.values()].flatMap(({ pool, item }) =>
        stuckIn({ load, waiting }, pool, now) ? [{ pool, next: item }] : [],
      );
      return { started, waiting, stuck };
    }),
  );

/** Start one that was let in, and give its slot and its place in the queue up when that is done. */
export const startLetIn = <A, E, R>(
  one: { readonly item: Waiting; readonly placement: PlacementDto },
  start: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> =>
  start.pipe(
    Effect.ensuring(
      Effect.sync(() => {
        opening.delete(one.placement);
        starting.delete(refKey(one.item));
      }),
    ),
  );

/** Do something with one thing that waits, with nobody else starting or dropping it meanwhile. */
export const withWaiting = <A, E, R>(
  ref: QueuedWorkRefDto,
  work: (change: Change) => Effect.Effect<A, E, R>,
): Effect.Effect<A, E | BadRequestError | ConflictError, R> =>
  Effect.suspend(() => {
    const key = refKey(ref);
    let mine = false;
    const claim = Effect.gen(function* () {
      if (starting.has(key)) return yield* new ConflictError({ message: "it is being started now" });
      const waiting = (yield* waitingHere).find((item) => refKey(item) === key);
      if (waiting === undefined) return yield* new BadRequestError({ message: "it does not wait any more" });
      mine = true;
      starting.add(key);
      return waiting.owner;
    });
    return turn
      .withPermits(1)(claim)
      .pipe(
        Effect.flatMap(work),
        Effect.ensuring(
          Effect.sync(() => {
            if (mine) starting.delete(key);
          }),
        ),
      );
  });
