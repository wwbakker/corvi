/** What a pool of a machine holds, and what waits for a slot of it. The pools themselves are in
 * `./machines.ts`. */
import { Schema } from "effect";

import { WorkerId } from "./runners.ts";

/** A pool's limit: a whole number, at least one (a pool of zero could never start anything). */
export const PoolLimit = Schema.Number.pipe(Schema.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(1)));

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

/** A pool now, with every workspace's sessions in it. */
export const PoolStatus = Schema.Struct({
  name: Schema.String,
  /** What a setting, a change or a command names it by: `<machine's id>/<name>`. */
  reference: Schema.String,
  /** A limit that is absent is no limit. */
  activeLimit: Schema.optional(PoolLimit),
  totalLimit: Schema.optional(PoolLimit),
  /** The workspaces of this server that may use it, by id. */
  workspaces: Schema.Array(Schema.String),
  /** How many hold a slot now. Either can be over its limit: what a person opens never waits. */
  active: Schema.Number,
  total: Schema.Number,
  /** How much of that is another Corvi's, which has the same machine: its sessions are not listed. */
  elsewhere: Schema.optional(Schema.Struct({ active: Schema.Number, total: Schema.Number })),
  sessions: Schema.Array(PoolSession),
  /** What waits, in the order it will start. */
  queue: Schema.Array(QueuedWork),
  /** Something waits, every place is taken and nothing in the pool works: it moves when a person
   * starts something now, closes a session or raises the limit. */
  stuck: Schema.Boolean,
});
export type PoolStatusDto = typeof PoolStatus.Type;

/** Which queued thing to start now, or to drop. */
export const QueuedWorkRef = Schema.Struct({
  kind: QueuedWorkKind,
  change: Schema.String,
  id: Schema.String,
});
export type QueuedWorkRefDto = typeof QueuedWorkRef.Type;

/** What a request is told when its work waits: the pool, and its place in the queue (1 is next). */
export const QueuedIn = Schema.Struct({
  /** As a person reads it: `mbp/heavy`. */
  pool: Schema.String,
  position: Schema.Number,
  /** The pool cannot move by itself (`PoolStatus.stuck`); absent when it can. */
  stuck: Schema.optional(Schema.Boolean),
  /** Why it cannot start yet whatever room there is: its machine is away. */
  problem: Schema.optional(Schema.String),
});
export type QueuedInDto = typeof QueuedIn.Type;
