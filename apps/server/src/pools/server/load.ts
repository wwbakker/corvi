/**
 * What a workspace's pools hold now, read from the live sessions of its changes. Nothing is stored,
 * and the read is strict: sessions that cannot be listed fail it, because "none" would free slots
 * that are taken.
 */
import { Effect } from "effect";

import { readInstance } from "@corvi/agents/node";
import { pendingInbound } from "@corvi/agents/instance";
import type { Change } from "@corvi/changes/record";
import { InternalError } from "@corvi/contracts/errors";
import type { PoolSessionDto, PoolSessionKind } from "@corvi/contracts/pools";
import { DEFAULT_CONTAINER_PROFILE, type PlacementDto, type WorkerInfoDto } from "@corvi/contracts/runners";
import { listSessions, type WorkerSession } from "@corvi/terminals/node/workers";
import {
  loadOf,
  poolOf,
  slotsOf,
  type PoolLoad,
  type ResolvedPool,
  type SessionFacts,
} from "@corvi/terminals/pools";

import { workspaceConfigSources } from "../../capabilities/configFiles.ts";
import { messageOf } from "../../capabilities/effect/support.ts";
import { changeDir, readChange } from "../../change/server/store.ts";
import { SCRIPT_METADATA } from "../../event-log/server/terminal-name.ts";
import { containerProfilesIn, profileForTarget } from "../../terminals/server/containerProfiles.ts";
import { ownerOfKey, sessionOwnerKey } from "../../terminals/server/owner.ts";
import { workerInfos } from "../../terminals/server/workerInfos.ts";
import { SHELLS } from "../../terminals/server/presenter.ts";
import { inRestartGrace } from "../../terminals/server/restart-grace.ts";
import { presentStatus, reportedAtOf, statusOf, stoppedWorkingAtOf } from "../../terminals/server/status.ts";
import { CONTAINER_METADATA, RUN_METADATA } from "../../terminals/server/window-reads.ts";
import { settingsOf, workspaceOf, type Workspace } from "../../workspace/server/index.ts";
import { isAwaitingSubagents } from "./awaiting.ts";

/** How long a session just opened counts as working before its agent has worked: a harness reports
 * waiting as it starts, before it reads the message it was started on. */
const START_GRACE_MS = 60_000;

/** The workspace's pools, each with its container reference as the key of the profile file it names in
 * the workspace: what a placement names. */
export const resolvedPools = (workspace: Workspace): Effect.Effect<readonly ResolvedPool[]> =>
  Effect.gen(function* () {
    const { pools } = settingsOf(workspace);
    if (!pools.some((pool) => pool.target.container !== undefined)) return pools;
    const profiles = yield* containerProfilesIn(workspaceConfigSources(workspace));
    return pools.map((pool) => {
      if (pool.target.container === undefined) return pool;
      const resolved = profileForTarget(profiles, pool.target);
      return "entry" in resolved
        ? { ...pool, target: { ...pool.target, container: resolved.entry.key } }
        : pool;
    });
  });

const placementOf = (session: WorkerSession): PlacementDto => {
  const container = session.metadata?.[CONTAINER_METADATA];
  return container === undefined
    ? { worker: session.worker, backend: "host" }
    : { worker: session.worker, backend: "container", container: container || DEFAULT_CONTAINER_PROFILE };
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

/** One session that holds a slot, and the pool it holds it in, when it is in one. */
type Holder = { readonly placement: PlacementDto; readonly pool?: string; readonly dto: PoolSessionDto };

/** A workspace's pools as they were read. */
export type WorkspaceLoad = {
  readonly pools: readonly ResolvedPool[];
  readonly workers: readonly WorkerInfoDto[];
  readonly holders: readonly Holder[];
  /** The changes with a live session, whatever it holds. */
  readonly live: ReadonlySet<string>;
};

/** What a session is called beside its kind: the script's or the subagent's name, what the agent calls
 * its session or the program it is, or what a shell runs. */
const labelOf = (session: WorkerSession): string => {
  const { [SCRIPT_METADATA]: script, subagentId, agent } = session.metadata ?? {};
  const reported = presentStatus(statusOf(session.id, session.incarnation), session.status)?.sessionName;
  return script ?? (subagentId || reported || agent || session.job || "terminal");
};

/** Read what the workspace's sessions hold. The orchestrator's pane is nobody's change and is left
 * out: it has limits of its own. */
export const readLoad = (workspace: Workspace): Effect.Effect<WorkspaceLoad, InternalError> =>
  Effect.gen(function* () {
    const pools = yield* resolvedPools(workspace);
    const { workers, sessions } = yield* Effect.tryPromise({
      try: async () => ({ workers: await workerInfos(), sessions: await listSessions() }),
      catch: (cause) =>
        new InternalError({ message: `the running sessions could not be read: ${messageOf(cause)}` }),
    });
    const byLabels = pools.some((pool) => pool.target.selector !== undefined);
    const cooldownMs = settingsOf(workspace).poolCooldownSeconds * 1000;
    const now = Date.now();
    const changes = new Map<string, Change | null>();
    const holders: Holder[] = [];
    const live = new Set<string>();
    for (const session of sessions) {
      const key = sessionOwnerKey(session);
      const owner = key === undefined ? undefined : ownerOfKey(key);
      if (!session.alive || owner?.role !== "change") continue;
      const { changeId } = owner;
      if (!changes.has(changeId))
        changes.set(changeId, yield* readChange(changeId).pipe(Effect.orElseSucceed(() => null)));
      const change = changes.get(changeId) ?? null;
      if (change === null || workspaceOf(change).id !== workspace.id) continue;
      live.add(changeId);
      const facts = yield* factsOf(session, change, now);
      const held = slotsOf(facts, now, cooldownMs);
      if (!held.total) continue;
      const on = workers.find((one) => one.id === session.worker);
      // Every worker that was described has an `os`. One without it has not been since this server
      // started, and has at most the labels it was started with.
      if (byLabels && on?.labels.os === undefined)
        return yield* new InternalError({
          message: `the worker "${on?.name ?? session.worker}" has sessions and has not said its labels yet, so which pool they are in is unknown`,
        });
      const pool = poolOf(pools, facts.placement, workers);
      holders.push({
        placement: facts.placement,
        ...(pool === undefined ? {} : { pool: pool.name }),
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
    return { pools, workers, holders, live };
  });

/** How full a pool is: its sessions, and what is being opened in it now (`opening`). */
export const poolLoad = (
  load: WorkspaceLoad,
  pool: ResolvedPool,
  opening: readonly PlacementDto[],
): PoolLoad => {
  const held = loadOf(
    load.holders
      .filter((holder) => holder.pool === pool.name)
      .map(({ dto }) => ({ total: true, active: dto.active })),
  );
  const coming = opening.filter((placement) => poolOf(load.pools, placement, load.workers) === pool).length;
  return { active: held.active + coming, total: held.total + coming };
};
