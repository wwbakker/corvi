/**
 * Worker pools: which pool a session is in, what it holds there, and whether more may start. Pure:
 * the server reads the sessions and the settings, and acts on the answer.
 *
 * Nothing about a pool is stored. A session's pool follows from where it runs, so an edited setting
 * applies to the sessions already there, and a restart has nothing to restore.
 */
import type { PoolSessionKind, WorkerPoolDto } from "@corvi/contracts/pools";
import { DEFAULT_CONTAINER_PROFILE, type PlacementDto, type WorkerInfoDto } from "@corvi/contracts/runners";

import { matchesSelector } from "./placement.ts";

/** A pool with its container reference resolved to the profile's key, which is what a placement
 * names. A reference no usable file answers stays as written, and matches nothing. */
export type ResolvedPool = WorkerPoolDto;

const matchesWorker = (
  pool: ResolvedPool,
  worker: PlacementDto["worker"],
  workers: readonly WorkerInfoDto[],
): boolean => {
  const { target } = pool;
  const info = workers.find((one) => one.id === worker);
  if (target.worker !== undefined) return worker === target.worker || info?.name === target.worker;
  if (target.selector !== undefined) return info !== undefined && matchesSelector(info, target.selector);
  return info?.local === true;
};

/** Whether a session placed there is one of the pool's. */
export const inPool = (
  pool: ResolvedPool,
  placement: PlacementDto,
  workers: readonly WorkerInfoDto[],
): boolean => {
  const { backend, container } = pool.target;
  if (container !== undefined) {
    if (placement.backend !== "container") return false;
    if ((placement.container ?? DEFAULT_CONTAINER_PROFILE) !== container) return false;
  } else if (backend !== undefined && placement.backend !== backend) return false;
  return matchesWorker(pool, placement.worker, workers);
};

/** The pool a session placed there is in: the first of the list that matches. */
export const poolOf = (
  pools: readonly ResolvedPool[],
  placement: PlacementDto,
  workers: readonly WorkerInfoDto[],
): ResolvedPool | undefined => pools.find((pool) => inPool(pool, placement, workers));

/** What was read about one live session. */
export type SessionFacts = {
  readonly kind: PoolSessionKind;
  readonly placement: PlacementDto;
  /** An agent on a turn, a run that has not ended, or a shell with a command in front of it. */
  readonly working: boolean;
  /** An agent on a turn that only waits for its subagents (`corvi subagent await`). */
  readonly awaiting?: boolean;
  /** It was opened, or this server started, too recently for its agent to have said anything. */
  readonly unheard?: boolean;
  /** When its agent was last seen working, while the server remembers it. */
  readonly lastWorkingAt?: number;
};

/** The slots a session holds. */
export type SlotsHeld = {
  readonly total: boolean;
  readonly active: boolean;
  /** While only the cooldown holds the active slot: when that ends. */
  readonly coolingUntil?: number;
};

const NOTHING: SlotsHeld = { total: false, active: false };

/** The slots one session holds. An idle shell on a worker's host holds none; in a container it still
 * holds the container. An agent that stops working keeps its active slot for `cooldownMs`, so an
 * answer typed straight away does not find another run started in between. */
export const slotsOf = (session: SessionFacts, now: number, cooldownMs: number): SlotsHeld => {
  if (session.kind === "shell" && !session.working)
    return session.placement.backend === "container" ? { total: true, active: false } : NOTHING;
  if (session.kind === "shell" || session.kind === "run") return { total: true, active: session.working };
  if (session.awaiting === true) return { total: true, active: false };
  if (session.working || session.unheard === true) return { total: true, active: true };
  const coolingUntil = session.lastWorkingAt === undefined ? now : session.lastWorkingAt + cooldownMs;
  return now < coolingUntil ? { total: true, active: true, coolingUntil } : { total: true, active: false };
};

/** How many slots of a pool are held. */
export type PoolLoad = { readonly active: number; readonly total: number };

export const loadOf = (held: readonly SlotsHeld[]): PoolLoad => ({
  active: held.filter((one) => one.active).length,
  total: held.filter((one) => one.total).length,
});

/** Whether one more session may start: a pool is under both its limits, and what starts takes a slot
 * of each. */
export const hasRoom = (pool: Pick<WorkerPoolDto, "active" | "total">, load: PoolLoad): boolean =>
  load.active < pool.active && load.total < pool.total;

/** Whether a pool cannot move by itself: something waits, every place is taken, and nothing in it
 * works. Agents that wait for their own queued subagents fill it like this, and so do idle ones. */
export const isStuck = (pool: Pick<WorkerPoolDto, "total">, load: PoolLoad, waiting: number): boolean =>
  waiting > 0 && load.active === 0 && load.total >= pool.total;
