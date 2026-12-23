/** Where a terminal runs: the pool it is in, the worker that holds its session, and the backend it runs
 * on there. */
import { Schema } from "effect";

/** A worker's name in a window's record: stable for as long as the worker is known to the server. */
export const WorkerId = Schema.String.pipe(Schema.brand("corvi/WorkerId"));
export type WorkerId = typeof WorkerId.Type;

/** The worker on the server's own machine: the terminal host of its state directory. */
export const LOCAL_WORKER: WorkerId = WorkerId.make("local");

/** How a session runs on its worker: directly on the machine, or in a container there. */
export const BackendKind = Schema.Literals(["host", "container"]);
export type BackendKind = typeof BackendKind.Type;

/** A directory or file of the worker's that a container profile adds to its containers. `target`
 * absent means the same path inside. */
export const ContainerProfileMount = Schema.Struct({
  source: Schema.String,
  target: Schema.optional(Schema.String),
  readOnly: Schema.optional(Schema.Boolean),
});
export type ContainerProfileMountDto = typeof ContainerProfileMount.Type;

/** A port between 1 and 65535. */
export const Port = Schema.Number.pipe(
  Schema.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(1), Schema.isLessThanOrEqualTo(65535)),
);

/** The container profile a container backend uses when none is named: the built-in
 * `default.container.md`, Corvi's own Containerfile, unless a workspace's file of that name hides it. */
export const DEFAULT_CONTAINER_PROFILE = "default";

/** Where something is asked to run. Every field is optional: one that is absent is answered by
 * the level above (a request, then a script's or a subagent profile's own, the change, the
 * workspace, the global settings), and at the end by the first pool the workspace may use, directly on
 * the machine. */
export const RunnerTarget = Schema.Struct({
  /** The pool: `<machine>/<pool>`, or `<machine>` for its first (`./machines.ts`). */
  pool: Schema.optional(Schema.String),
  backend: Schema.optional(BackendKind),
  /** The container profile a `container` backend uses: a reference to a `.container.md` file (its
   * name, its path or its key). */
  container: Schema.optional(Schema.String),
});
export type RunnerTargetDto = typeof RunnerTarget.Type;

/** The part of a target that is not where but how, which is all the settings say: a workspace's pools
 * are a setting of their own (`runsOn`). */
export const SessionEnvironmentChoice = Schema.Struct({
  backend: RunnerTarget.fields.backend,
  container: RunnerTarget.fields.container,
});
export type SessionEnvironmentChoiceDto = typeof SessionEnvironmentChoice.Type;

/** Whether a level's word replaces the container profile of the levels before it: it says `host`,
 * or names a profile of its own. Then theirs is not what runs, and need not be read. */
export const replacesContainer = (level: RunnerTargetDto): boolean =>
  level.backend === "host" || level.container !== undefined;

/** A target with every level laid over the one before it, field by field: the first is the
 * outermost (the global settings), the last the request's own. A `backend` and a `container` are one
 * choice: a level that names a container profile asks for a container whatever a level before said,
 * and one that says `host` drops a profile named before it. */
export const mergeTargets = (...levels: readonly (RunnerTargetDto | undefined)[]): RunnerTargetDto => {
  let merged: RunnerTargetDto = {};
  for (const level of levels) {
    if (level === undefined) continue;
    const { backend, container } = merged;
    const pool = level.pool ?? merged.pool;
    // A level that says both keeps both, so one that contradicts itself is refused by name
    // (`place`) rather than read one way.
    const how = {
      backend: level.backend ?? (level.container !== undefined ? ("container" as const) : backend),
      container: replacesContainer(level) ? level.container : container,
    };
    merged = {
      ...(pool !== undefined ? { pool } : {}),
      ...(how.backend !== undefined ? { backend: how.backend } : {}),
      ...(how.container !== undefined ? { container: how.container } : {}),
    };
  }
  return merged;
};

/** A worker as the server knows it. */
export const WorkerInfo = Schema.Struct({
  id: WorkerId,
  name: Schema.String,
  /** The worker on the server's own machine. */
  local: Schema.Boolean,
  /** Whether the server can reach it now: a session cannot be placed on one it cannot. */
  connected: Schema.Boolean,
  backends: Schema.Array(BackendKind),
  /** The container runtime behind `container`, when it has one. */
  runtime: Schema.optional(Schema.String),
  /** The harness programs found on it, by harness id, for the `host` backend. */
  harnesses: Schema.Array(Schema.String),
  /** How many sessions it holds. */
  sessions: Schema.Number,
  protocol: Schema.optional(Schema.Number),
  buildId: Schema.optional(Schema.String),
  /** How it differs from the worker this server would start, in a sentence each; empty when it
   * does not. */
  differences: Schema.Array(Schema.String),
  /** The changes whose checkouts are on it now, by id. Absent for this machine's worker. */
  changes: Schema.optional(Schema.Array(Schema.String)),
  /** The changes whose checkouts are being copied to or from it now, each with what is being
   * copied. */
  moving: Schema.optional(Schema.Array(Schema.Struct({ change: Schema.String, step: Schema.String }))),
});
export type WorkerInfoDto = typeof WorkerInfo.Type;

/** What giving up a worker answers: the changes that go on from the copy last handed over. */
export const GiveUpWorkerResponse = Schema.Struct({ changes: Schema.Array(Schema.String) });

/** A container profile a picker offers: the reference a choice stores (the bare name while it names
 * this one file, else its key), and how it is shown. */
export const ContainerProfileChoice = Schema.Struct({
  reference: Schema.String,
  key: Schema.String,
  label: Schema.String,
  source: Schema.Literals(["builtin", "workspace", "repository"]),
  /** The workspace's or the repository's name. */
  sourceLabel: Schema.optional(Schema.String),
  /** Every reference that names this file where it is offered (its bare name while that is its
   * alone, its path, its key): what a stored value is matched against. */
  names: Schema.Array(Schema.String),
});
export type ContainerProfileChoiceDto = typeof ContainerProfileChoice.Type;

/** The container profiles a scope's settings can name: a workspace's, or every workspace's for the
 * global level. */
export const ContainerProfileChoices = Schema.Struct({ containers: Schema.Array(ContainerProfileChoice) });

/** An image this machine's worker built for a profile's Containerfile, with the profile files that
 * build it now. One no file builds and no container uses is unused: removing it costs only a build
 * the next time that text is asked for. */
export const BuiltImage = Schema.Struct({
  tag: Schema.String,
  /** The runtime's own words. */
  size: Schema.String,
  created: Schema.String,
  /** A container, running or not, was made from it. */
  inUse: Schema.Boolean,
  profiles: Schema.Array(Schema.Struct({ key: Schema.String, label: Schema.String })),
});
export type BuiltImageDto = typeof BuiltImage.Type;

export const BuiltImages = Schema.Struct({
  images: Schema.Array(BuiltImage),
  /** Why none could be listed: the local worker is not running, or it cannot list them. */
  problem: Schema.optional(Schema.String),
  /** The worker has not started: asking with `start` starts it, as opening a terminal does. */
  stopped: Schema.optional(Schema.Boolean),
});
export type BuiltImagesDto = typeof BuiltImages.Type;

/** Which built image to remove. */
export const RemoveImage = Schema.Struct({ tag: Schema.String });

/** What removing images did: each tag removed, and each the runtime refused, with why. */
export const RemovedImages = Schema.Struct({
  removed: Schema.Array(Schema.String),
  failed: Schema.Array(Schema.Struct({ tag: Schema.String, reason: Schema.String })),
});
export type RemovedImagesDto = typeof RemovedImages.Type;

/** A pool a new window can be asked to run in. */
export const PoolChoice = Schema.Struct({
  /** What a target names it by. */
  reference: Schema.String,
  /** The machine's name, and the pool's with it where the machine has several. */
  label: Schema.String,
  /** It is on the server's own machine. */
  local: Schema.Boolean,
  connected: Schema.Boolean,
  /** Whether a container can be asked for there. */
  containers: Schema.Boolean,
});
export type PoolChoiceDto = typeof PoolChoice.Type;

/** What a new window of a change can be asked to run on: where it runs when nothing is asked (the
 * change's word over the settings', its pool always named), the container profiles there are, and the
 * pools its workspace may use. */
export const RunnerChoices = Schema.Struct({
  target: RunnerTarget,
  containers: Schema.Array(ContainerProfileChoice),
  pools: Schema.Array(PoolChoice),
});
export type RunnerChoicesDto = typeof RunnerChoices.Type;

/** Where a session was placed. */
export const Placement = Schema.Struct({
  worker: WorkerId,
  /** The pool's name on that machine. Absent is the machine's first. */
  pool: Schema.optional(Schema.String),
  backend: BackendKind,
  /** The container profile's key, with the `container` backend: the file it was placed with. */
  container: Schema.optional(Schema.String),
});
export type PlacementDto = typeof Placement.Type;

/** Why a session could not be placed where it was asked to run. There is no fallback: a session
 * that asked for a container never quietly runs on the host. */
export const PlacementRefusalReason = Schema.Literals([
  /** There is no pool of the name that was asked for, or its machine cannot be reached. */
  "NoMatchingWorker",
  /** The workspace may not use the pool that was asked for, or may use none. */
  "PoolNotOpen",
  /** The worker does not have the backend. */
  "BackendUnavailable",
  /** The change's checkout lives on another worker, where sessions still run. */
  "CheckoutBusyOnWorker",
  /** A checkout of the change cannot be used there: one in place or a linked worktree is only on
   * the local worker's host. */
  "CheckoutIncompatibleWithRunner",
  /** The container profile named is no usable file: none, one turned off or with problems, or a
   * name several files answer. */
  "UnknownContainerProfile",
  /** The target contradicts itself: the host backend, and a container profile. */
  "ContradictoryTarget",
  /** An agent was asked for on a worker of another machine, on a harness whose state (its login,
   * its settings, its conversations) cannot be given to another machine. It never runs on the
   * worker machine's own. */
  "AgentStateNotDelivered",
]);
export type PlacementRefusalReason = typeof PlacementRefusalReason.Type;

export const PlacementRefusal = Schema.Struct({
  reason: PlacementRefusalReason,
  message: Schema.String,
});
export type PlacementRefusalDto = typeof PlacementRefusal.Type;

/** The placement fields a script's or a subagent profile's file may carry, read from its frontmatter:
 * the pool its window runs in, the backend it runs on, and the container profile. A reason is added for each that is there and unreadable. */
export const readPlacementFields = (
  fields: Readonly<Record<string, unknown>>,
  reasons: string[],
): { readonly pool?: string; readonly backend?: BackendKind; readonly container?: string } => {
  const rawPool = fields["pool"];
  const pool = typeof rawPool === "string" && rawPool.trim() !== "" ? rawPool.trim() : undefined;
  if (rawPool !== undefined && pool === undefined)
    reasons.push("pool: a machine's name, or <machine>/<pool>");
  const rawBackend = fields["backend"];
  const backend = Schema.is(BackendKind)(rawBackend) ? rawBackend : undefined;
  if (rawBackend !== undefined && backend === undefined) reasons.push("backend: host or container");
  const rawContainer = fields["container"];
  const container =
    typeof rawContainer === "string" && rawContainer.trim() !== "" ? rawContainer.trim() : undefined;
  if (rawContainer !== undefined && container === undefined)
    reasons.push("container: the name of a container profile");
  if (backend === "host" && container !== undefined)
    reasons.push("container: applies to the container backend, and backend says host");
  return {
    ...(pool !== undefined ? { pool } : {}),
    ...(backend !== undefined ? { backend } : {}),
    ...(container !== undefined ? { container } : {}),
  };
};
