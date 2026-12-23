/**
 * What the pools of this server's machines hold now, read from the live sessions of every workspace's
 * changes. No count is stored, and the read is strict: sessions that cannot be listed fail it, because
 * "none" would free slots that are taken.
 */
import { Effect } from "effect";

import { readInstance } from "@corvi/agents/node";
import { pendingInbound } from "@corvi/agents/instance";
import type { Change } from "@corvi/changes/record";
import { InternalError } from "@corvi/contracts/errors";
import type { PoolSessionDto, PoolSessionKind } from "@corvi/contracts/pools";
import { DEFAULT_CONTAINER_PROFILE, type PlacementDto, type WorkerInfoDto } from "@corvi/contracts/runners";
import { listSessions, type WorkerSession } from "@corvi/terminals/node/workers";
import type { MachinePoolDto, MachinesSettingsDto } from "@corvi/contracts/machines";
import {
  poolLabel,
  poolOfSession,
  poolsOn,
  referenceTo,
  type Machine,
  type PoolOnMachine,
} from "@corvi/terminals/machines";
import { loadOf, slotsOf, type PoolLoad, type SessionFacts } from "@corvi/terminals/pools";

import { messageOf } from "../../capabilities/effect/support.ts";
import { runtimeConfig } from "../../capabilities/runtime.ts";
import { changeDir, readChange } from "../../change/server/store.ts";
import { SCRIPT_METADATA } from "../../event-log/server/terminal-name.ts";
import { ownerOfKey, sessionOwnerKey } from "../../terminals/server/owner.ts";
import { workerInfos } from "../../terminals/server/workerInfos.ts";
import { SHELLS } from "../../terminals/server/presenter.ts";
import { inRestartGrace } from "../../terminals/server/restart-grace.ts";
import { presentStatus, reportedAtOf, statusOf, stoppedWorkingAtOf } from "../../terminals/server/status.ts";
import { CONTAINER_METADATA, POOL_METADATA, RUN_METADATA } from "../../terminals/server/window-reads.ts";
import { settingsOf, workspaceOf } from "../../workspace/server/index.ts";
import { heldIn, type HeldByPool } from "@corvi/workers/node/remote";
import { isAwaitingSubagents } from "./awaiting.ts";

/** How long a session just opened counts as working before its agent has worked: a harness reports
 * waiting as it starts, before it reads the message it was started on. */
const START_GRACE_MS = 60_000;

const placementOf = (session: WorkerSession): PlacementDto => {
  const { [CONTAINER_METADATA]: container, [POOL_METADATA]: pool } = session.metadata ?? {};
  return {
    worker: session.worker,
    ...(pool === undefined ? {} : { pool }),
    ...(container === undefined
      ? { backend: "host" }
      : { backend: "container", container: container || DEFAULT_CONTAINER_PROFILE }),
  };
};

const kindOf = (session: WorkerSession, hasStatus: boolean): PoolSessionKind => {
  const metadata = session.metadata ?? {};
  if ((metadata.subagentId ?? "") !== "") return "subagent";
  if (metadata[RUN_METADATA] !== undefined) return "run";
  return hasStatus || (metadata.agent ?? "") !== "" ? "agent" : "shell";
};

const factsOf = (session: WorkerSession, change: Change, now: number): Effect.Effect<SessionFacts> =>
  Effect.gen(function* () {
    const { id, incarnation } = session;
    const placement = placementOf(session);
    const status = presentStatus(statusOf(id, incarnation), session.status);
    const kind = kindOf(session, status !== undefined);
    if (kind === "run") return { kind, placement, working: true };
    if (kind === "shell")
      return { kind, placement, working: session.job !== undefined && !SHELLS.includes(session.job) };
    // A subagent handed a turn works, whatever its reporter last said; one stopped at a prompt of its
    // own waits for the user.
    const record =
      kind === "subagent" ? yield* readInstance(changeDir(change), session.metadata?.subagentId ?? "") : null;
    const claimed =
      record !== null && (record.inFlight !== undefined || pendingInbound(record) !== undefined);
    const lastWorkingAt = stoppedWorkingAtOf(id, incarnation);
    const seenWorking = status?.state === "working" || lastWorkingAt !== undefined;
    const justOpened = !seenWorking && now - Date.parse(session.createdAt) < START_GRACE_MS;
    const silent = status === undefined && reportedAtOf(id, incarnation) === undefined && inRestartGrace(now);
    return {
      kind,
      placement,
      working: status?.state === "working" || (claimed && status?.blocked !== true),
      awaiting: isAwaitingSubagents(id),
      unheard: justOpened || silent,
      ...(lastWorkingAt === undefined ? {} : { lastWorkingAt }),
    };
  });

/** A pool as the count and the queue know it. */
export type CountedPool = {
  readonly machine: Machine;
  readonly pool: MachinePoolDto;
  /** What tells it from every other: `<machine's id>/<name>`. */
  readonly reference: string;
  /** As a person reads it: `mbp`, or `mbp/heavy` where the machine has several. */
  readonly label: string;
};

const counted = (on: PoolOnMachine, machines: MachinesSettingsDto): CountedPool => ({
  machine: on.machine,
  pool: on.pool,
  reference: referenceTo(on),
  label: poolLabel(on, machines),
});

/** One session that holds a slot, and the pool it holds it in. */
type Holder = { readonly pool: string; readonly dto: PoolSessionDto };

/** The pools of this server's machines as they were read. */
export type ServerLoad = {
  readonly machines: MachinesSettingsDto;
  readonly workers: readonly WorkerInfoDto[];
  readonly holders: readonly Holder[];
  /** What other Corvis hold on the machines, by the machine and the pool's name. */
  readonly elsewhere: ReadonlyMap<string, HeldByPool>;
};

/** The pool something placed there is in. A machine that is not known any more still has one. */
export const poolAt = (
  { machines, workers }: Pick<ServerLoad, "machines" | "workers">,
  { worker, pool }: Pick<PlacementDto, "worker" | "pool">,
): CountedPool => {
  const machine: Machine = workers.find((one) => one.id === worker) ?? { id: worker, name: worker };
  return counted({ machine, pool: poolOfSession(machine, pool, machines) }, machines);
};

/** The pools of one machine, in their order. */
export const poolsOfMachine = (
  { machines }: Pick<ServerLoad, "machines">,
  machine: Machine,
): readonly CountedPool[] => poolsOn(machine, machines).map((pool) => counted({ machine, pool }, machines));

/** What a session is called beside its kind: the script's or the subagent's name, what the agent calls
 * its session or the program it is, or what a shell runs. */
const labelOf = (session: WorkerSession): string => {
  const { [SCRIPT_METADATA]: script, subagentId, agent } = session.metadata ?? {};
  const reported = presentStatus(statusOf(session.id, session.incarnation), session.status)?.sessionName;
  return script ?? (subagentId || reported || agent || session.job || "terminal");
};

/** Read what the sessions of every change here hold. The orchestrators' panes are nobody's change and
 * are left out: they have limits of their own. */
export const readLoad: Effect.Effect<ServerLoad, InternalError> = Effect.gen(function* () {
  const { machines } = runtimeConfig();
  const { workers, sessions } = yield* Effect.tryPromise({
    try: async () => ({ workers: await workerInfos(), sessions: await listSessions() }),
    catch: (cause) =>
      new InternalError({ message: `the running sessions could not be read: ${messageOf(cause)}` }),
  });
  const now = Date.now();
  const changes = new Map<string, Change | null>();
  const holders: Holder[] = [];
  for (const session of sessions) {
    const key = sessionOwnerKey(session);
    const owner = key === undefined ? undefined : ownerOfKey(key);
    if (!session.alive || owner?.role !== "change") continue;
    const { changeId } = owner;
    if (!changes.has(changeId))
      changes.set(changeId, yield* readChange(changeId).pipe(Effect.orElseSucceed(() => null)));
    const change = changes.get(changeId) ?? null;
    if (change === null) continue;
    const facts = yield* factsOf(session, change, now);
    const cooldownMs = settingsOf(workspaceOf(change)).poolCooldownSeconds * 1000;
    const held = slotsOf(facts, now, cooldownMs);
    if (!held.total) continue;
    holders.push({
      pool: poolAt({ machines, workers }, facts.placement).reference,
      dto: {
        id: session.id,
        kind: facts.kind,
        change: changeId,
        window: session.metadata?.window ?? session.id,
        label: labelOf(session),
        worker: session.worker,
        active: held.active,
        ...(held.coolingUntil === undefined
          ? {}
          : { coolingUntil: new Date(held.coolingUntil).toISOString() }),
      },
    });
  }
  return { machines, workers, holders, elsewhere: new Map() };
});

/** What this server holds of a pool: its sessions there, and what is being opened in it now (`opening`). */
const ownLoad = (load: ServerLoad, reference: string, opening: readonly PlacementDto[]): PoolLoad => {
  const held = loadOf(
    load.holders
      .filter((holder) => holder.pool === reference)
      .map(({ dto }) => ({ total: true, active: dto.active })),
  );
  const coming = opening.filter((placement) => poolAt(load, placement).reference === reference).length;
  return { active: held.active + coming, total: held.total + coming };
};

/** The same of every pool of a machine, by name. */
export const heldOnMachine = (
  load: ServerLoad,
  machine: Machine,
  opening: readonly PlacementDto[],
): HeldByPool =>
  Object.fromEntries(
    poolsOfMachine(load, machine).map(({ pool, reference }) => [
      pool.name,
      ownLoad(load, reference, opening),
    ]),
  );

/** What other Corvis hold of a pool. */
export const heldElsewhere = (load: ServerLoad, { machine, pool }: CountedPool): PoolLoad =>
  heldIn(poolsOn(machine, load.machines), pool.name, load.elsewhere.get(machine.id) ?? {});

/** How full a pool is, whoever runs what is in it. */
export const poolLoad = (load: ServerLoad, pool: CountedPool, opening: readonly PlacementDto[]): PoolLoad => {
  const [own, others] = [ownLoad(load, pool.reference, opening), heldElsewhere(load, pool)];
  return { active: own.active + others.active, total: own.total + others.total };
};
