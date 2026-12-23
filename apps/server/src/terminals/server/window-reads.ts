/**
 * Live-session reconciliation: the change's windows as the registry merged with the sessions the
 * terminal host reports alive. Reads rebuild the registry from the live set, so a server restart
 * loses nothing and duplicates nothing; a pane the host no longer reports is pruned, and a closed
 * pane stays closed (its tombstone, `./window-env.ts`). The mutations are `./windows.ts`'s.
 */
import { basename } from "node:path";
import { Effect } from "effect";

import { endedWell, type CommandFailure, type KeepOpen, type SessionEnd } from "@corvi/terminals/model";
import type { OpenAgentSession } from "@corvi/contracts/terminal";
import type { RawWindow } from "../../integrations/types.ts";
import { runtimeConfig } from "../../capabilities/runtime.ts";
import { listChanges } from "../../change/server/index.ts";
import { LOCAL_WORKER, type WorkerId } from "@corvi/contracts/runners";
import {
  listSessions,
  remoteWorkerFacts,
  workerConnected,
  workerRunning,
  type SessionInfo,
} from "@corvi/terminals/node/workers";
import { clearStatus, presentStatus, pruneStatuses, statusOf, type AgentStatus } from "./status.ts";
import { pruneSnapshots, snapshotKey } from "@corvi/terminals/node/snapshots";
import {
  changeOwner,
  ownerKey,
  ownerOfKey,
  sessionOwnerKey,
  type OwnerKey,
  type TerminalOwner,
} from "./owner.ts";
import { noteOutput, pruneOutputMarks, type PaneOutput } from "./output-marks.ts";
import { presentWindow, type PresentedWindow } from "./presenter.ts";
import {
  prune as pruneRegistry,
  rebuild,
  records as registryRecords,
  save,
  withRegistryLock,
  type LiveWindow,
  type PaneAgentSession,
  type WindowRecord,
} from "./registry.ts";
import {
  agentOptions,
  commandOptions,
  dirOf,
  isClosedSession,
  loadClosed,
  placeOf,
  pruneClosedSessions,
  whereOf,
} from "./window-env.ts";

/** What another machine is called, also while it cannot be reached. */
const nameOf = (worker: WorkerId): string =>
  remoteWorkerFacts(worker)?.name ??
  runtimeConfig().devices.find((device) => device.id === worker)?.name ??
  worker;

export const asFailure = (error: unknown): CommandFailure => ({
  message: error instanceof Error ? error.message : String(error),
  stderr: "",
  exitCode: 1,
});

/** Whether a window that asked for `keepOpen` keeps a session that ended like this. An end nobody
 * knows is not a success, so a window kept on failure stays. */
const keepsEnded = (keepOpen: KeepOpen | undefined, end: SessionEnd | undefined): boolean =>
  keepOpen === "on-failure" ? end === undefined || !endedWell(end) : keepOpen === true;

/** The workers' sessions for an owner, grouped into windows. A live session is a pane; a dead one
 * is only included when its window asked to keep one that ended like it (`keep`) *and* the
 * persisted record still lists it (`known`), so a pane the user closed does not reappear as a
 * frozen one. A worker that is not running has no sessions; it is not started just to be asked. */
/** The metadata field a session in a container names its container profile in: what says, for a
 * window found with no record, that it does not run on its worker's host. */
export const CONTAINER_METADATA = "container";

/** The metadata field a session names the pool it was opened in: two pools of one machine cannot be told
 * apart by where a session runs. */
export const POOL_METADATA = "pool";

export const hostLive = async (
  owner: OwnerKey,
  keep: ReadonlyMap<string, KeepOpen | undefined>,
  known: ReadonlySet<string>,
): Promise<{ live: LiveWindow[]; sessions: Map<string, SessionInfo> }> => {
  loadClosed();
  const sessions = await listSessions();
  // A worker that is not running was not asked: its tombstones wait for it.
  pruneClosedSessions(new Set(sessions.map((session) => session.id)), workerRunning);
  const grouped = new Map<string, string[]>();
  const workerOf = new Map<string, WorkerId>();
  const containerOf = new Map<string, string>();
  const poolOf = new Map<string, string>();
  const byId = new Map<string, SessionInfo>();
  for (const session of sessions) {
    if (sessionOwnerKey(session) !== owner) continue;
    const window = session.metadata?.window ?? session.id;
    if (!session.alive) clearStatus(session.id, session.incarnation);
    // An explicitly closed pane is never re-adopted, even while its pty lingers.
    if (isClosedSession(session.id)) continue;
    if (!session.alive && !(keepsEnded(keep.get(window), session) && known.has(session.id))) continue;
    const panes = grouped.get(window) ?? [];
    panes.push(session.id);
    grouped.set(window, panes);
    workerOf.set(window, session.worker);
    const container = session.metadata?.[CONTAINER_METADATA];
    if (container !== undefined) containerOf.set(window, container);
    const pool = session.metadata?.[POOL_METADATA];
    if (pool !== undefined) poolOf.set(window, pool);
    byId.set(session.id, session);
  }
  const live: LiveWindow[] = [...grouped].map(([id, panes]) => ({
    id,
    worker: workerOf.get(id)!,
    panes,
    ...(poolOf.has(id) ? { pool: poolOf.get(id)! } : {}),
    ...(containerOf.has(id) ? { backend: "container" as const, container: containerOf.get(id)! } : {}),
  }));
  return { live, sessions: byId };
};

/** The live host windows of an owner, plus the session map the presenter reads status from. The
 * keep-open and known-pane sets come from the persisted records, so a rebuild cannot resurrect a
 * pane that was explicitly closed. */
export const liveFor = async (
  owner: OwnerKey,
): Promise<{ live: LiveWindow[]; host: Map<string, SessionInfo> }> => {
  const previous = registryRecords(owner);
  const keep = new Map(previous.map((record) => [record.id, record.keepOpen]));
  const known = new Set(previous.flatMap((record) => [...record.panes]));
  const host = await hostLive(owner, keep, known);
  return { live: host.live, host: host.sessions };
};

/** The record's agent sessions that are still open: their pane is alive, in the incarnation they were
 * recorded for. */
const openAgentSessions = (
  record: WindowRecord,
  host: ReadonlyMap<string, SessionInfo>,
): readonly OpenAgentSession[] =>
  (record.agentSessions ?? [])
    .filter(({ pane, incarnation }: PaneAgentSession) => {
      const session = host.get(pane);
      return session?.alive === true && session.incarnation === incarnation;
    })
    .map(({ pane, harness, sessionId }) => ({ pane, harness, sessionId }));

/** The raw window a host session presents as. A labelled one (a script run) uses the label as
 * its name and lets the presenter speak; a plain shell uses its directory. `title` is the name the
 * user gave it, which the presenter shows in place of either; `place` is where the shell is now
 * and `terminalTitle` what the terminal calls itself, which the presenter prefers in that order;
 * `command` is what is running in front of it. */
export const hostRaw = (
  record: WindowRecord,
  dir: string,
  session: SessionInfo | undefined,
  status: AgentStatus | undefined,
): RawWindow => {
  const place = placeOf(dir, session?.workingDirectory);
  // Where the pane is now, as both the page's `cwd` and its `where` want it: the announced
  // directory once the shell has said one, and the directory it was opened in until then.
  const cwd = session?.workingDirectory ?? session?.cwd;
  const where = whereOf(dir, cwd);
  const agent = session?.alive === false ? undefined : session?.metadata?.agent?.trim();
  return {
    index: 0,
    id: record.id,
    name: record.label ?? basename(dir),
    ...(record.title !== undefined ? { title: record.title } : {}),
    ...(place !== undefined ? { place } : {}),
    ...(session?.title !== undefined ? { terminalTitle: session.title } : {}),
    // What the pane is running now, which is what `running`-style presentation wants: a shell at a
    // prompt names itself, a job names itself, and neither is the directory the window was opened
    // in. A labelled window keeps the label's own "sh": its script says what it is, and the
    // command string it runs is already the better answer for its detail.
    command: record.label !== undefined ? "sh" : (session?.job ?? record.command ?? "sh"),
    active: record.active,
    activity: record.activity,
    directory: basename(dir),
    named: true,
    options: { ...agentOptions(status), ...commandOptions(record, session) },
    ...(record.harness === undefined && session?.metadata?.harness === undefined
      ? {}
      : { harness: session?.metadata?.harness ?? record.harness }),
    ...(agent ? { agent } : {}),
    ...(cwd === undefined ? {} : { cwd }),
    ...(where === undefined ? {} : { where }),
    panes: [...record.panes],
    activePane: record.activePane,
    subagent: (session?.metadata?.subagentId?.trim() ?? "") !== "",
    ...(record.worker === LOCAL_WORKER && record.backend === "host"
      ? {}
      : {
          runner: {
            worker: record.worker,
            ...(record.worker === LOCAL_WORKER ? {} : { machine: nameOf(record.worker) }),
            backend: record.backend,
            ...(record.container !== undefined ? { container: record.container } : {}),
          },
        }),
    ...(workerConnected(record.worker) ? {} : { unreachable: true }),
  };
};

/** A pane's agent status: a stored value wins (`null` is an explicit clear); otherwise the host's
 * OSC parse. A stale `working` (a reporter that died mid-turn) presents as no status. */
const statusFor = (session: SessionInfo | undefined): AgentStatus | undefined =>
  presentStatus(
    session === undefined ? undefined : statusOf(session.id, session.incarnation),
    session?.status,
  );

/** The record as one pane of it presents: a script runs in the window's first pane, whose session id
 * is the window id, so only that pane carries the script's label and command. A shell split beside
 * the run is a plain shell, and is not "still running" for as long as it lives. */
const paneRecord = (record: WindowRecord, pane: string): WindowRecord => {
  if (pane === record.id || (record.label === undefined && record.command === undefined)) return record;
  const { label: _label, command: _command, ...plain } = record;
  return plain;
};

/** The owner's windows, presented. Rebuilds and persists the registry from the live host
 * sessions. */
export const listWindowsAsync = (owner: TerminalOwner): Promise<PresentedWindow[]> =>
  withRegistryLock(async () => {
    const key = ownerKey(owner);
    const dir = await dirOf(owner);
    const { live, host } = await liveFor(key);
    const rebuilt = rebuild(key, live, workerConnected);
    const presentedPanes = new Map<string, PresentedWindow>();
    const outputs = new Map<string, PaneOutput>();
    for (const record of rebuilt) {
      for (const pane of record.panes) {
        const session = host.get(pane);
        if (session === undefined) continue;
        const own = presentWindow(hostRaw(paneRecord(record, pane), dir, session, statusFor(session)));
        presentedPanes.set(pane, own);
        // A subagent's window is no agent's to the presenter, but it repaints like one.
        const agent = own.agent || session.metadata?.subagentId !== undefined;
        outputs.set(pane, { incarnation: session.incarnation, lastSeq: session.lastSeq, agent });
      }
    }
    const records = save(key, noteOutput(key, rebuilt, outputs));
    return records.map((record, index) => {
      // A window's label and status come from its active pane; a split window is still one tab.
      const session = host.get(record.activePane) ?? host.get(record.panes[0] ?? "");
      const agentSessions = openAgentSessions(record, host);
      const presented = presentWindow({
        ...hostRaw(record, dir, session, statusFor(session)),
        index,
        ...(agentSessions.length === 0 ? {} : { agentSessions }),
      });
      // Busy, working and silent are the whole window's: a build or an agent's turn in a pane that is
      // not focused still runs, and closing the window would end it. `agent` stays the focused pane's,
      // since it is how the window presents; the power rule reads `working` for the rest.
      const panes = record.panes.flatMap((pane) => {
        const paneSession = host.get(pane);
        const own = presentedPanes.get(pane);
        if (paneSession?.alive !== true || own === undefined) return [];
        // Nothing stored (not even a clear) and nothing parsed from OSC: not heard since this server
        // started. A stale `working` was heard, and reads as the idle agent it presents as.
        const silent =
          own.agent &&
          statusOf(paneSession.id, paneSession.incarnation) === undefined &&
          paneSession.status === undefined;
        return [{ busy: own.busy, working: own.working, silent }];
      });
      const whole = {
        ...presented,
        busy: panes.some((pane) => pane.busy),
        working: panes.some((pane) => pane.working),
      };
      return panes.some((pane) => pane.silent) ? { ...whole, silent: true } : whole;
    });
  });

/** Every change's windows, in the one call the navigation column asks for. Registry entries for
 * changes that no longer exist are pruned, so the file does not grow forever. */
export const allWindowsAsync = async (): Promise<Record<string, PresentedWindow[]>> => {
  const changeList = await Effect.runPromise(Effect.catch(listChanges(), () => Effect.succeed([])));
  const existing = new Set(changeList.map((change) => change.id));
  // An orchestrator's records are not a change's: they stay while the registry holds them, and
  // go when its window is closed.
  const ownerExists = (key: OwnerKey): boolean => {
    const owner = ownerOfKey(key);
    return owner.role === "orchestrator" || existing.has(owner.changeId);
  };
  pruneRegistry(ownerExists);
  pruneOutputMarks(ownerExists);
  const sessions = await listSessions();
  pruneStatuses(
    new Set(
      sessions.filter((session) => session.alive).map((session) => `${session.id}#${session.incarnation}`),
    ),
  );
  // A snapshot survives only while its session is live or its record asked to be kept open (a
  // frozen command window is still worth looking behind). Everything else — a dead incarnation,
  // a session that exited while detached — is pruned here, on the watcher's poll.
  const keptOpen = keptOpenPanes(
    [...existing].map((changeId) => registryRecords(ownerKey(changeOwner(changeId)))),
  );
  pruneSnapshots(liveSnapshotKeys(sessions, keptOpen));
  const ids = new Set<string>(existing);
  for (const session of sessions) {
    const key = sessionOwnerKey(session);
    if (!session.alive || key === undefined) continue;
    const owner = ownerOfKey(key);
    if (owner.role === "change" && existing.has(owner.changeId)) ids.add(owner.changeId);
  }
  const result: Record<string, PresentedWindow[]> = {};
  for (const id of ids) result[id] = await listWindowsAsync(changeOwner(id));
  return result;
};

export type RecordExtra = Pick<WindowRecord, "command" | "label" | "keepOpen" | "notify" | "harness">;

/** The pane session ids whose window asked to be kept open, across every change's records. A pane
 * is named directly, not by its window, so closing a pane releases its own retained screen even
 * when the window (and its other panes) live on. Pure, so the rule is testable without a registry
 * file. */
export const keptOpenPanes = (recordsByChange: readonly (readonly WindowRecord[])[]): Set<string> => {
  const ids = new Set<string>();
  for (const records of recordsByChange) {
    for (const record of records) {
      if (!record.keepOpen) continue;
      for (const pane of record.panes) ids.add(pane);
    }
  }
  return ids;
};

/** Whether a pane's window asked to be kept open. The session hub holds a pane's screen after its
 * session exits only while the record still lists that pane, so a pane the user closed is released
 * — even the window's first, whose session id equals the window id. */
export const isKeptOpen = (owner: OwnerKey, paneSessionId: string, end?: SessionEnd): boolean =>
  registryRecords(owner).some(
    (record) => keepsEnded(record.keepOpen, end) && record.panes.includes(paneSessionId),
  );

/** The `(id, incarnation)` snapshot keys to keep: live sessions, plus the panes of a kept-open
 * window (their frozen output must still be replayable). A closed pane is no longer in its record,
 * so its snapshot is pruned; dead sessions that were not kept are pruned too. */
export const liveSnapshotKeys = (
  sessions: readonly SessionInfo[],
  keptOpen: ReadonlySet<string>,
): Set<string> =>
  new Set(
    sessions
      .filter((session) => session.alive || keptOpen.has(session.id))
      .map((session) => snapshotKey(session.id, session.incarnation)),
  );

/** A command run that ended well and took its window with it, though its end was to be announced. */
export type EndedRun = {
  readonly session: string;
  readonly change: string;
  readonly window: string;
  readonly label: string;
};

/** The session metadata that names the script whose successful end is announced without a window. */
export const ENDED_RUN_METADATA = "announceEnd";

/** The runs that ended well with no window left to say so, from the dead sessions the host retains
 * (a bounded number, none across its own restart). A failed run keeps its window, which speaks for
 * itself; a session ended by a signal was closed, not finished. */
export const endedRunsAsync = async (): Promise<EndedRun[]> => {
  const runs: EndedRun[] = [];
  for (const session of await listSessions()) {
    const label = session.metadata?.[ENDED_RUN_METADATA];
    const key = sessionOwnerKey(session);
    if (session.alive || label === undefined || key === undefined || !endedWell(session)) continue;
    const owner = ownerOfKey(key);
    if (owner.role !== "change") continue;
    runs.push({
      session: `${session.id}#${session.incarnation}`,
      change: owner.changeId,
      window: session.metadata?.window ?? session.id,
      label,
    });
  }
  return runs;
};

/** The session metadata that marks the run of one command (a script), which works for as long as it
 * lives. */
export const RUN_METADATA = "run";

/** The session metadata that marks a run of an `onCreate` script, which sets a new worktree up: its
 * label, and its key, which tells two repositories' scripts with one label apart. */
export const SETUP_METADATA = { label: "setup", key: "setupKey" } as const;

/** Where the latest run of one of a change's `onCreate` scripts is. */
export type SetupRun = {
  readonly label: string;
  readonly window: string;
  /** `exitCode` is absent when the run was stopped rather than ending itself. */
  readonly state:
    | { readonly _tag: "Running" }
    | { readonly _tag: "Done" }
    | { readonly _tag: "Failed"; readonly exitCode?: number };
};

const setupStateOf = (session: SessionInfo): SetupRun["state"] => {
  if (session.alive) return { _tag: "Running" };
  if (endedWell(session)) return { _tag: "Done" };
  const stopped = (session.signal ?? 0) > 0 || session.exitCode === undefined;
  return { _tag: "Failed", ...(stopped ? {} : { exitCode: session.exitCode }) };
};

/** The latest run of each `onCreate` script of an owner, from the sessions the host holds: the live
 * ones, and the ended ones it retains (a bounded number, none across its own restart). Running a
 * script again replaces how it ended before. */
export const setupRunsAsync = async (owner: TerminalOwner): Promise<readonly SetupRun[]> => {
  const key = ownerKey(owner);
  const latest = new Map<string, SessionInfo>();
  for (const session of await listSessions()) {
    const script = session.metadata?.[SETUP_METADATA.key];
    if (script === undefined || sessionOwnerKey(session) !== key) continue;
    const before = latest.get(script);
    if (before === undefined || before.createdAt <= session.createdAt) latest.set(script, session);
  }
  return [...latest].map(([script, session]) => ({
    label: session.metadata?.[SETUP_METADATA.label] ?? script,
    window: session.metadata?.window ?? session.id,
    state: setupStateOf(session),
  }));
};
