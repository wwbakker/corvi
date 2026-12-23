/**
 * The window registry: the product's ordered windows for each owner (a change, or a workspace's
 * orchestrator; `./owner.ts`), persisted across a server restart.
 *
 * The registry is the product's, not the substrate's: a window's order, label and active flag
 * outlive the host process that backs it. The live set is rebuilt on every read by merging the
 * persisted records with the windows the host sessions actually have (sessions whose metadata
 * names this owner). A persisted record whose backing is gone is dropped; a live backing with no
 * record is appended. That is what makes a restart lossless and non-duplicating.
 *
 * `mergeRecords` is pure and unit-tested; `rebuild`/`save` are the only I/O.
 */
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { stateDir } from "@corvi/configuration/node";
import { writeAtomicSync } from "../../capabilities/files.ts";
import { LOCAL_WORKER, WorkerId, type BackendKind } from "@corvi/contracts/runners";
import { WINDOW_TITLE_MAX } from "@corvi/contracts/terminal";
import type { KeepOpen, Notify } from "@corvi/terminals/model";
import { storedOwnerKey, type OwnerKey } from "./owner.ts";
import { resumesById } from "../../harnesses/server/implementation.ts";

/** A window that currently exists, as the workers report it: the live panes are the sessions whose
 * metadata names this window, on the worker that holds them. */
export type LiveWindow = {
  readonly id: string;
  readonly worker: WorkerId;
  /** The live pane session ids, in the host's order. */
  readonly panes: readonly string[];
  /** The pool its sessions were opened in, when they say one. */
  readonly pool?: string;
  /** The backend its sessions say they run on, when they say one, and the container profile. */
  readonly backend?: BackendKind;
  readonly container?: string;
  readonly label?: string;
  readonly command?: string;
};

/** The session an agent has open in a pane, as its reporter last said or the window was opened to
 * resume. Kept here rather than with the status: an idle agent does not report again after a server
 * restart, and its session is still open. It is the pane's only in this incarnation. */
export type PaneAgentSession = {
  readonly pane: string;
  readonly incarnation: number;
  /** A harness that resumes its sessions by id. */
  readonly harness: string;
  readonly sessionId: string;
};

/** A window as the product remembers it. `id` is the window's own, opaque and stable for its life
 * and across a server restart; `panes` are the host sessions it holds, in order. */
export type WindowRecord = {
  readonly id: string;
  /** The worker that holds the window's sessions, and the backend they run on there. */
  readonly worker: WorkerId;
  readonly backend: BackendKind;
  /** The pool of that machine it was opened in, for a pane that is split off it. */
  readonly pool?: string;
  /** The container profile its sessions run in, on the `container` backend. */
  readonly container?: string;
  /** The pane session ids, in order. A pane is a host session; the window is a container. */
  readonly panes: readonly string[];
  /** The focused pane's session id. */
  readonly activePane: string;
  readonly label?: string;
  /** The name the user gave the window from its tab. Separate from `label`, which means "this is
   * a script run": a named shell is still idle. Outlives the shell in the window; blank means
   * no name at all. */
  readonly title?: string;
  /** The harness label this window's environment belongs to. */
  readonly harness?: string;
  readonly command?: string;
  /** A command window that stays after it ends, always or only when it failed, so its frozen last
   * output and exit state are shown rather than the window vanishing. */
  readonly keepOpen?: KeepOpen;
  /** Whether the end of a kept window wants the user (the notification edge): any end, or only a
   * failed one. */
  readonly notify?: Notify;
  /** At most one per pane; absent when there is none. */
  readonly agentSessions?: readonly PaneAgentSession[];
  readonly active: boolean;
  readonly activity: boolean;
  readonly createdAt: string;
};

/** The registry as this module holds it. The file names `owners` `changes`, its name from before
 * owners existed; `read` and `write` are the only places that know that. */
type Persisted = {
  readonly version: typeof VERSION;
  readonly owners: Map<OwnerKey, WindowRecord[]>;
  /** The sessions the user closed, kept so a restart does not re-adopt a lingering pty. See
   * `windows.ts`; a tombstone is dropped once its worker no longer lists the session. */
  readonly closed: ClosedSession[];
};

/** A closed session, and the worker to ask whether it is gone. */
export type ClosedSession = { readonly id: string; readonly worker: WorkerId };

/** The file's version. Version 1 had no workers: its records and closed ids are the local
 * worker's, on the host backend, and are read as that; the next write is version 2. */
const VERSION = 2;

const FILE = "terminal-windows.json";
const path = (): string => join(stateDir(), FILE);

const empty = (): Persisted => ({ version: VERSION, owners: new Map(), closed: [] });

const workerIn = (value: unknown): WorkerId =>
  typeof value === "string" && value !== "" ? WorkerId.make(value) : LOCAL_WORKER;

/** The closed sessions as the file holds them: a bare id in a version 1 file, the local worker's. */
const parseClosed = (value: unknown): ClosedSession[] =>
  !Array.isArray(value)
    ? []
    : value.flatMap((raw: unknown): ClosedSession[] => {
        if (typeof raw === "string") return [{ id: raw, worker: LOCAL_WORKER }];
        if (raw === null || typeof raw !== "object") return [];
        const { id, worker } = raw as Record<string, unknown>;
        return typeof id === "string" ? [{ id, worker: workerIn(worker) }] : [];
      });

/** Read the registry, treating anything unreadable as empty. A corrupt file is a reset, not a
 * server failure: the window labels are a convenience, never the shells themselves. Each
 * owner's records are parsed from the current shape; entries the parser cannot describe are
 * dropped. */
export const read = (): Persisted => {
  try {
    const parsed = JSON.parse(readFileSync(path(), "utf8")) as {
      version?: unknown;
      changes?: Record<string, unknown>;
      closed?: unknown;
    };
    if (
      (parsed.version !== 1 && parsed.version !== VERSION) ||
      typeof parsed.changes !== "object" ||
      parsed.changes === null
    )
      return empty();
    const owners = new Map<OwnerKey, WindowRecord[]>();
    for (const [key, records] of Object.entries(parsed.changes))
      owners.set(storedOwnerKey(key), parseRecords(records));
    return { version: VERSION, owners, closed: parseClosed(parsed.closed) };
  } catch {
    return empty();
  }
};

const parseAgentSessions = (value: unknown): readonly PaneAgentSession[] =>
  !Array.isArray(value)
    ? []
    : value.flatMap((raw: unknown): PaneAgentSession[] => {
        if (raw === null || typeof raw !== "object") return [];
        const { pane, incarnation, harness, sessionId } = raw as Record<string, unknown>;
        return typeof pane === "string" &&
          typeof incarnation === "number" &&
          resumesById(harness) &&
          typeof sessionId === "string"
          ? [{ pane, incarnation, harness, sessionId }]
          : [];
      });

/** A record with these agent sessions: none is an absent field, so a record without any is the same
 * however it came to have none. */
const withAgentSessions = (
  { agentSessions: _previous, ...record }: WindowRecord,
  sessions: readonly PaneAgentSession[],
): WindowRecord => (sessions.length === 0 ? record : { ...record, agentSessions: sessions });

/** One persisted record, parsed from the current shape, or from version 1's, which named no worker
 * and no backend: those are the local worker's host sessions. A record without an id, or without a
 * non-empty list of string `panes`, is dropped: a file this parser cannot describe loses the
 * entries, rather than inventing a window for them. A title is read the way the writer stores it
 * (trimmed) and capped, so a hand-edited file cannot carry a name the UI does not offer. */
export const parseRecords = (records: unknown): WindowRecord[] => {
  if (!Array.isArray(records)) return [];
  const out: WindowRecord[] = [];
  for (const raw of records) {
    if (raw === null || typeof raw !== "object") continue;
    const record = raw as Partial<WindowRecord> & { readonly id?: unknown; readonly backend?: unknown };
    if (typeof record.id !== "string") continue;
    if (
      !Array.isArray(record.panes) ||
      record.panes.length === 0 ||
      !record.panes.every((pane) => typeof pane === "string")
    )
      continue;
    const panes = [...record.panes];
    const title = typeof record.title === "string" ? record.title.trim().slice(0, WINDOW_TITLE_MAX) : "";
    const activePane =
      typeof record.activePane === "string" && panes.includes(record.activePane)
        ? record.activePane
        : panes[0]!;
    const parsed: WindowRecord = {
      id: record.id,
      worker: workerIn(record.worker),
      backend: record.backend === "container" ? "container" : "host",
      ...(typeof record.pool === "string" ? { pool: record.pool } : {}),
      ...(record.backend === "container" && typeof record.container === "string"
        ? { container: record.container }
        : {}),
      panes,
      activePane,
      ...(typeof record.label === "string" ? { label: record.label } : {}),
      ...(title === "" ? {} : { title }),
      ...(typeof record.harness === "string" ? { harness: record.harness } : {}),
      ...(typeof record.command === "string" ? { command: record.command } : {}),
      ...(record.keepOpen === true || record.keepOpen === "on-failure" ? { keepOpen: record.keepOpen } : {}),
      ...(record.notify === true || record.notify === "on-failure" ? { notify: record.notify } : {}),
      active: record.active === true,
      activity: record.activity === true,
      createdAt: typeof record.createdAt === "string" ? record.createdAt : new Date().toISOString(),
    };
    out.push(withAgentSessions(parsed, parseAgentSessions(record.agentSessions)));
  }
  return out;
};

const write = (registry: Persisted): void => {
  mkdirSync(dirname(path()), { recursive: true });
  writeAtomicSync(
    path(),
    JSON.stringify({
      version: registry.version,
      changes: Object.fromEntries(registry.owners),
      closed: registry.closed,
    }),
  );
};

const same = (left: readonly WindowRecord[], right: readonly WindowRecord[]): boolean =>
  JSON.stringify(left) === JSON.stringify(right);

/** Write only when the owner's records actually changed. The watcher polls every 1.5 s; a rebuild
 * that rewrote the file on every tick would fight concurrent mutations. */
const writeIfChanged = (registry: Persisted, owner: OwnerKey, next: readonly WindowRecord[]): void => {
  if (same(registry.owners.get(owner) ?? [], next)) return;
  registry.owners.set(owner, [...next]);
  write(registry);
};

/** The sessions explicitly closed, so a restart does not re-adopt a lingering pty. */
export const closedSessions = (): readonly ClosedSession[] => read().closed;

/** Replace the closed sessions, writing only when they changed. Caller holds the registry lock
 * (every caller already does: closes, and the sweep that prunes a tombstone once its pty is gone). */
export const saveClosed = (closed: readonly ClosedSession[]): void => {
  const registry = read();
  if (JSON.stringify(registry.closed) === JSON.stringify(closed)) return;
  write({ ...registry, closed: [...closed] });
};

/** Serialize registry read-modify-writes in this process, so a poll's rebuild cannot clobber a
 * route's mutation (or two mutations each other). Non-reentrant: only wrap top-level operations. */
let queue: Promise<unknown> = Promise.resolve();
export const withRegistryLock = <T>(work: () => Promise<T>): Promise<T> => {
  const run = queue.then(work, work);
  queue = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
};

/** Merge the persisted records with the live windows: keep a record's position, pane order, label,
 * user-given name and active flags while its panes live, drop records whose panes are all gone, and
 * append new windows. A record whose worker is not `connected` is kept exactly as it is: nobody
 * could be asked what it holds, and unknown is not gone. The registry is authoritative for a window's **identity**, but a live pane
 * whose metadata names an existing window is adopted even when the record does not list it yet (a
 * split that crashed between opening its session and saving): otherwise that shell would be
 * invisible and immortal. A pane the user closed never reaches here — `hostLive` tombstones it,
 * so it cannot be re-adopted while its pty lingers. Pure. */
export const mergeRecords = (
  previous: readonly WindowRecord[],
  live: readonly LiveWindow[],
  connected: (worker: WorkerId) => boolean,
): WindowRecord[] => {
  const remaining = new Map(live.map((window) => [window.id, window]));
  const ordered: WindowRecord[] = [];
  for (const record of previous) {
    const window = remaining.get(record.id);
    if (window === undefined) {
      if (!connected(record.worker)) ordered.push(record);
      continue;
    }
    remaining.delete(record.id);
    const livePanes = new Set(window.panes);
    const panes = [
      ...record.panes.filter((pane) => livePanes.has(pane)),
      ...window.panes.filter((pane) => !record.panes.includes(pane)),
    ];
    if (panes.length === 0) continue; // every pane is gone: the window is too
    const activePane = panes.includes(record.activePane) ? record.activePane : (panes[0] ?? "");
    const merged: WindowRecord = {
      ...record,
      worker: window.worker,
      panes,
      activePane,
      ...(window.label !== undefined ? { label: window.label } : {}),
      ...(window.command !== undefined ? { command: window.command } : {}),
    };
    ordered.push(
      withAgentSessions(
        merged,
        (record.agentSessions ?? []).filter((session) => panes.includes(session.pane)),
      ),
    );
  }
  for (const window of remaining.values()) {
    const panes = [...window.panes];
    if (panes.length === 0) continue;
    ordered.push({
      id: window.id,
      worker: window.worker,
      // A window found with no record was opened by a server that crashed before saving it. Only
      // its sessions' worker is known; a session on another backend says so in its metadata.
      backend: window.backend ?? "host",
      ...(window.pool !== undefined ? { pool: window.pool } : {}),
      ...(window.container !== undefined ? { container: window.container } : {}),
      panes,
      activePane: panes[0] ?? "",
      ...(window.label !== undefined ? { label: window.label } : {}),
      ...(window.command !== undefined ? { command: window.command } : {}),
      active: false,
      activity: false,
      createdAt: new Date().toISOString(),
    });
  }
  return withSuccessorActive(previous, ordered);
};

/** `next` with one window made active when it has windows and none of them is; an active one
 * already there is left as it is.
 * When the active window of `previous` is gone, its neighbour in `previous`'s row takes over, as a
 * browser selects the tab beside the one you close: the first survivor after it, else the nearest
 * survivor before it. Only windows of `previous` qualify, so a background window appended in the
 * same rebuild is never chosen over one the user arranged. With no survivor (or no active window
 * before), the first window is active. Pure. */
export const withSuccessorActive = (
  previous: readonly WindowRecord[],
  next: readonly WindowRecord[],
): WindowRecord[] => {
  if (next.length === 0 || next.some((record) => record.active)) return [...next];
  const ids = new Set(next.map((record) => record.id));
  const closed = previous.findIndex((record) => record.active);
  const successor =
    closed < 0
      ? undefined
      : (previous.slice(closed + 1).find((record) => ids.has(record.id)) ??
        previous
          .slice(0, closed)
          .reverse()
          .find((record) => ids.has(record.id)));
  const chosen = successor?.id ?? next[0]!.id;
  return next.map((record) => (record.id === chosen ? { ...record, active: true } : record));
};

/** The owner's records, rebuilt against the live windows and persisted when they changed. */
export const rebuild = (
  owner: OwnerKey,
  live: readonly LiveWindow[],
  connected: (worker: WorkerId) => boolean,
): WindowRecord[] => {
  const registry = read();
  const merged = mergeRecords(registry.owners.get(owner) ?? [], live, connected);
  writeIfChanged(registry, owner, merged);
  return merged;
};

/** Replace an owner's records (after a mutation) and persist them when they changed. */
export const save = (owner: OwnerKey, records: readonly WindowRecord[]): WindowRecord[] => {
  const registry = read();
  writeIfChanged(registry, owner, records);
  return [...records];
};

/** A record's agent sessions with one pane's replaced, or removed. In the panes' order, so a report that
 * says nothing new leaves the record as it was, whichever pane spoke last. */
const replaceAgentSession = (
  record: WindowRecord,
  pane: string,
  session: Omit<PaneAgentSession, "pane"> | undefined,
): readonly PaneAgentSession[] =>
  record.panes.flatMap((id) => {
    if (id === pane) return session === undefined ? [] : [{ pane, ...session }];
    return (record.agentSessions ?? []).filter((entry) => entry.pane === id);
  });

/** Record the agent session a pane has open, or with `undefined` that it has none. A pane no record
 * lists is left alone. Caller holds the registry lock. */
export const saveAgentSession = (
  owner: OwnerKey,
  pane: string,
  session: Omit<PaneAgentSession, "pane"> | undefined,
): void => {
  const registry = read();
  writeIfChanged(
    registry,
    owner,
    (registry.owners.get(owner) ?? []).map((record) =>
      record.panes.includes(pane)
        ? withAgentSessions(record, replaceAgentSession(record, pane, session))
        : record,
    ),
  );
};

/** Forget an owner's windows (a completed or cancelled change, a closed orchestrator). */
export const remove = (owner: OwnerKey): void => {
  const registry = read();
  if (!registry.owners.delete(owner)) return;
  write(registry);
};

/** Drop the registry entries `keep` does not hold on to (those of changes that no longer exist),
 * so the file does not grow with every change id ever recorded. One read and one write, with the
 * decision made per key in between: an owner registered a moment ago is judged as it is. */
export const prune = (keep: (owner: OwnerKey) => boolean): void => {
  const registry = read();
  let changed = false;
  for (const owner of [...registry.owners.keys()]) {
    if (keep(owner)) continue;
    registry.owners.delete(owner);
    changed = true;
  }
  if (changed) write(registry);
};

/** The persisted records for one owner. */
export const records = (owner: OwnerKey): WindowRecord[] => read().owners.get(owner) ?? [];

/** The owners the registry knows about, so an owner with no windows still lists. */
export const owners = (): OwnerKey[] => [...read().owners.keys()];
