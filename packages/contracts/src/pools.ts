/** Worker pools: how many sessions a workspace lets work, and live, at the same time on a target, and
 * what waits for a slot. */
import { Schema } from "effect";

import { RunnerTarget, WorkerId } from "./runners.ts";

/** A pool's limit: a whole number, at least one (a pool of zero could never start anything). */
export const PoolLimit = Schema.Number.pipe(Schema.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(1)));

/** One pool, as the settings hold it. The first pool of the list whose target matches where a session
 * runs is the session's; one that matches none has no limit. A target that names neither a worker nor
 * a selector means this machine, as everywhere; one that names no backend means either. */
export const WorkerPool = Schema.Struct({
  name: Schema.String,
  target: RunnerTarget,
  /** How many of its sessions may work at the same time. */
  active: PoolLimit,
  /** How many of its sessions may live at the same time, working or waiting. */
  total: PoolLimit,
});
export type WorkerPoolDto = typeof WorkerPool.Type;

export const WorkerPools = Schema.mutable(Schema.Array(WorkerPool));

/** How long, in seconds, an agent that stops working keeps its active slot: a whole number, zero or
 * more (zero frees it at once). */
export const PoolCooldownSeconds = Schema.Number.pipe(
  Schema.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
);

/** The cooldown in effect when no scope sets one. */
export const DEFAULT_POOL_COOLDOWN_SECONDS = 60;

/** What a session is to a pool: an agent a person or a change opened, a subagent, a script's run, or a
 * plain shell. */
export const PoolSessionKind = Schema.Literals(["agent", "subagent", "run", "shell"]);
export type PoolSessionKind = typeof PoolSessionKind.Type;

/** A session that holds a slot of a pool. */
export const PoolSession = Schema.Struct({
  id: Schema.String,
  kind: PoolSessionKind,
  /** The change it belongs to. */
  change: Schema.String,
  /** The window it is in, for the page to open. */
  window: Schema.String,
  label: Schema.String,
  worker: WorkerId,
  /** Whether it holds an active slot too; every session listed holds a total one. */
  active: Schema.Boolean,
  /** While only its cooldown holds the active slot: when that ends. */
  coolingUntil: Schema.optional(Schema.String),
});
export type PoolSessionDto = typeof PoolSession.Type;

/** What waits: a subagent to open, or a script to run. */
export const QueuedWorkKind = Schema.Literals(["subagent", "script"]);
export type QueuedWorkKind = typeof QueuedWorkKind.Type;

/** One thing that waits for a slot. `id` is a subagent's id, or a queued run's own. */
export const QueuedWork = Schema.Struct({
  kind: QueuedWorkKind,
  id: Schema.String,
  change: Schema.String,
  label: Schema.String,
  queuedAt: Schema.String,
  /** Why it cannot start even with a slot free, as the last try answered: its worker is away, say.
   * It then holds nothing up. */
  problem: Schema.optional(Schema.String),
});
export type QueuedWorkDto = typeof QueuedWork.Type;

/** A pool now. */
export const PoolStatus = Schema.Struct({
  name: Schema.String,
  target: RunnerTarget,
  activeLimit: PoolLimit,
  totalLimit: PoolLimit,
  /** How many hold a slot now. Either can be over its limit: what a person opens never waits. */
  active: Schema.Number,
  total: Schema.Number,
  sessions: Schema.Array(PoolSession),
  /** What waits, in the order it will start. */
  queue: Schema.Array(QueuedWork),
  /** Something waits, every place is taken and nothing in the pool works: it moves when a person
   * starts something now, closes a session or raises the limit. */
  stuck: Schema.Boolean,
});
export type PoolStatusDto = typeof PoolStatus.Type;

/** A workspace's pools, in the order of the settings. */
export const PoolsResponse = Schema.Struct({
  workspace: Schema.String,
  pools: Schema.Array(PoolStatus),
  /** What waits in no pool: its pool was taken out of the settings, or where it runs cannot be told
   * now. It starts at the next look, or says why it cannot. */
  unplaced: Schema.Array(QueuedWork),
});
export type PoolsResponseDto = typeof PoolsResponse.Type;

/** Which queued thing to start now, or to drop. */
export const QueuedWorkRef = Schema.Struct({
  kind: QueuedWorkKind,
  change: Schema.String,
  id: Schema.String,
});
export type QueuedWorkRefDto = typeof QueuedWorkRef.Type;

/** What a request is told when its work waits: the pool, and its place in the queue (1 is next). */
export const QueuedIn = Schema.Struct({
  pool: Schema.String,
  position: Schema.Number,
  /** The pool cannot move by itself (`PoolStatus.stuck`); absent when it can. */
  stuck: Schema.optional(Schema.Boolean),
});
export type QueuedInDto = typeof QueuedIn.Type;
