/**
 * The change's windows: the registry merged with the live host sessions, and the mutations the
 * routes expose.
 *
 * Interactive terminals, action runs and subagents are all `host` windows (a session id in the
 * terminal host). The registry gives them one ordered, labelled, active-flagged list per change,
 * and the same pure presenter draws them.
 *
 * Reads rebuild the registry from the live set, so a server restart loses nothing and duplicates
 * nothing.
 */
import { randomBytes } from "node:crypto";
import { basename, isAbsolute, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { Effect } from "effect";

import { CLAUDE_PLUGIN_DIRS_ENV, claudePluginDirs } from "@corvi/agents/node";
import type { CommandFailure, NewWindowOptions } from "@corvi/terminals/model";
import type { RawWindow } from "../../integrations/types.ts";
import { WINDOW_TITLE_MAX } from "@corvi/contracts/terminal";
import { env, stateDir } from "@corvi/configuration/node";
import { announce } from "../../capabilities/bus.ts";
import { childEnv } from "../../capabilities/env.ts";
import { changeDir, listChanges, readChange } from "../../change/server/index.ts";
import { hostClient, hostRunning, type SessionInfo } from "./host.ts";
import { ensureScreen } from "./session.ts";
import { clearStatus, presentStatus, pruneStatuses, statusOf, type AgentStatus } from "./status.ts";
import { pruneSnapshots, snapshotKey } from "./snapshots.ts";
import { presentWindow, type PresentedWindow } from "./presenter.ts";
import {
  closedIds,
  prune as pruneRegistry,
  rebuild,
  records as registryRecords,
  remove as removeRecords,
  save,
  saveClosed,
  withRegistryLock,
  type LiveWindow,
  type WindowRecord,
} from "./registry.ts";

const asFailure = (error: unknown): CommandFailure => ({
  message: error instanceof Error ? error.message : String(error),
  stderr: "",
  exitCode: 1,
});

/** The shell a new window runs: the user's own, or `/bin/sh` when the server has none. */
const shell = (): string => process.env.SHELL ?? "/bin/sh";

const freshId = (): string => `w-${randomBytes(5).toString("hex")}`;

/** Session ids the user explicitly closed. `pty.kill()` signals SIGHUP, which a process can
 * ignore, so the pty (and the host session) can outlive the close; without this tombstone a later
 * rebuild would re-adopt it and recreate the window. Ids are random, so a tombstone never blocks a
 * new session, and `hostLive` drops each one once its pty is gone. */
const closedSessions = new Set<string>();
let closedLoaded = false;

/** Load the persisted tombstones once. They are written with the registry, so a server restart
 * does not re-adopt a closed pane whose pty still lingers. */
const loadClosed = (): void => {
  if (closedLoaded) return;
  closedLoaded = true;
  for (const id of closedIds()) closedSessions.add(id);
};

/** Tombstone a pane's session id as explicitly closed, and persist it for the next server. */
const markClosed = (sessionId: string): void => {
  loadClosed();
  closedSessions.add(sessionId);
  saveClosed([...closedSessions]);
};

/** The URL path the page opens the terminal socket on. The route and the client share this one
 * spelling, so it lives beside the route that serves it. */
export const terminalSocketPath = (id: string): string =>
  `/api/changes/${encodeURIComponent(id)}/terminal/socket`;

/** The checkout's own CLI entry, put in front of a host session's PATH. An installed `corvi` from
 * another checkout may not have this channel's commands, and the server's `putCliOnPath`
 * deliberately lets an installed one win for `start`/`stop` — so a host session seeds the
 * matching entry explicitly. */
const cliBinDir = (): string =>
  join(fileURLToPath(new URL("../../../../../", import.meta.url)), "apps", "cli", "bin");

/** The change's context for a host window. The host replaces its own environment with this one
 * (`session.open` env is the whole environment), so the scrub here actually wins. `TMUX` and
 * `TMUX_PANE` are dropped: a host session is not a tmux pane, and a reporter that inherited them
 * would write to a tmux server Corvi does not own. */
const changeEnv = (changeId: string, dir: string): Record<string, string> => {
  const child = childEnv(process.env, {
    [env("CHANGE_ID")]: changeId,
    [env("CHANGE_DIR")]: dir,
    // The app's log file, so an extension's own errors are filed instead of drawn into the pane:
    // the pty parses and persists whatever a Corvi command writes to stderr. Same file the
    // desktop pipes the server's output into.
    [env("LOG")]: join(stateDir(), "log"),
  });
  delete child.TMUX;
  delete child.TMUX_PANE;
  // Corvi's Claude Code plugin, for any `claude` started in this pane (its reporter and CLI guide).
  child[CLAUDE_PLUGIN_DIRS_ENV] = claudePluginDirs(child[CLAUDE_PLUGIN_DIRS_ENV]);
  const cli = cliBinDir();
  child.PATH = child.PATH === undefined ? cli : `${cli}:${child.PATH}`;
  return child;
};

const dirOf = async (changeId: string): Promise<string> => {
  const change = await Effect.runPromise(Effect.catch(readChange(changeId), () => Effect.succeed(null)));
  return change === null ? process.cwd() : changeDir(change);
};

/** The host sessions for a change, grouped into windows. A live session is a pane; a dead one is
 * only included when its window asked to keep it (`keep`) *and* the persisted record still lists
 * it (`known`), so a pane the user closed does not reappear as a frozen one. A host that is not
 * running has no sessions; it is not started just to be asked. */
const hostLive = async (
  changeId: string,
  keep: ReadonlySet<string>,
  known: ReadonlySet<string>,
): Promise<{ live: LiveWindow[]; sessions: Map<string, SessionInfo> }> => {
  loadClosed();
  if (!hostRunning()) return { live: [], sessions: new Map() };
  const client = await hostClient();
  const sessions = await client.list();
  // Drop tombstones whose pty is gone: once the host no longer reports the session alive it cannot
  // be re-adopted, so the set stays bounded by the lingering-kill window. The pruned set is written
  // back, so the file does not grow with every session ever closed.
  const aliveIds = new Set(sessions.filter((session) => session.alive).map((session) => session.id));
  let pruned = false;
  for (const id of closedSessions) {
    if (aliveIds.has(id)) continue;
    closedSessions.delete(id);
    pruned = true;
  }
  if (pruned) saveClosed([...closedSessions]);
  const grouped = new Map<string, string[]>();
  const byId = new Map<string, SessionInfo>();
  for (const session of sessions) {
    if (session.metadata?.change !== changeId) continue;
    const window = session.metadata?.window ?? session.id;
    if (!session.alive) clearStatus(session.id, session.incarnation);
    // An explicitly closed pane is never re-adopted, even while its pty lingers.
    if (closedSessions.has(session.id)) continue;
    if (!session.alive && !(keep.has(window) && known.has(session.id))) continue;
    const panes = grouped.get(window) ?? [];
    panes.push(session.id);
    grouped.set(window, panes);
    byId.set(session.id, session);
  }
  const live: LiveWindow[] = [...grouped].map(([id, panes]) => ({ id, kind: "host" as const, panes }));
  return { live, sessions: byId };
};

/** The live host windows of a change, plus the session map the presenter reads status from. The
 * keep-open and known-pane sets come from the persisted records, so a rebuild cannot resurrect a
 * pane that was explicitly closed. */
const liveFor = async (changeId: string): Promise<{ live: LiveWindow[]; host: Map<string, SessionInfo> }> => {
  const previous = registryRecords(changeId);
  const keep = new Set(previous.filter((record) => record.keepOpen).map((record) => record.id));
  const known = new Set(previous.flatMap((record) => [...record.panes]));
  const host = await hostLive(changeId, keep, known);
  return { live: host.live, host: host.sessions };
};

/** The option facts a host window adds for the agent presenter: the status its reporter set,
 * through the CLI/HTTP store or the OSC parse, in the same vocabulary the presenters read. */
const agentOptions = (status: AgentStatus | undefined): Record<string, string> =>
  status === undefined
    ? {}
    : {
        "@agent_status": status.state,
        ...(status.name ? { "@agent_name": status.name } : {}),
        ...(status.sessionName ? { "@agent_session_name": status.sessionName } : {}),
        ...(status.message ? { "@agent_last_message": status.message } : {}),
      };

/** The pane options a host window adds for the presenter: an action window's announced label and
 * its exit state, so `commandWindowPresenter` names it and marks a finished run as wanting the
 * user. */
const commandOptions = (record: WindowRecord, session: SessionInfo | undefined): Record<string, string> => {
  if (record.label === undefined) return {};
  return {
    "@corvi_action": record.label,
    "@corvi_notify": record.notify ? "1" : "0",
    ...(session !== undefined && !session.alive ? { "@corvi_exit": String(session.exitCode ?? 0) } : {}),
  };
};

/** How a directory outside the change is said: the last segment where a name has to stay short
 * (`placeOf`), the whole path where two places have to be told apart (`whereOf`). */
type Outside = "segment" | "path";

/** One rule for where a session is, relative to its change: the directory's own name at the root,
 * the path inside the change, and — outside it — whatever `outside` asks for. Both forms named
 * below are this function, so the path rule cannot drift between a window's name and its place. */
const locationOf = (changeDir: string, cwd: string | undefined, outside: Outside): string | undefined => {
  if (cwd === undefined || cwd === "") return undefined;
  const rel = relative(changeDir, cwd);
  if (rel === "") return basename(changeDir);
  if (rel.startsWith("..") || isAbsolute(rel)) return outside === "path" ? cwd : basename(cwd);
  return rel;
};

/** Where a session is now, as a window may be named by it: its announced cwd relative to the
 * change (`corvi`, `corvi/packages/terminals`). The change's own root is its directory name, and a
 * cwd outside the change (or reached through another path to the same place) is its last segment —
 * a window never carries a path that says nothing, and the relative form is what makes it short. */
export const placeOf = (changeDir: string, cwd: string | undefined): string | undefined =>
  locationOf(changeDir, cwd, "segment");

/** Where a window is, in the form the page shows it: the change-relative path inside the change,
 * the absolute path outside it. Where a name can give the path up to stay short, this one says as
 * much as it was given: two windows in different places have to be told apart. */
export const whereOf = (changeDir: string, cwd: string | undefined): string | undefined =>
  locationOf(changeDir, cwd, "path");

/** The raw window a host session presents as. A labelled one (an action run) uses the label as
 * its name and lets the presenter speak; a plain shell uses its directory. `title` is the name the
 * user gave it, which the presenter shows in place of either; `place` is where the shell is now
 * and `terminalTitle` what the terminal calls itself, which the presenter prefers in that order;
 * `command` is what is running in front of it. */
const hostRaw = (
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
  return {
    index: 0,
    id: record.id,
    name: record.label ?? basename(dir),
    ...(record.title !== undefined ? { title: record.title } : {}),
    ...(place !== undefined ? { place } : {}),
    ...(session?.title !== undefined ? { terminalTitle: session.title } : {}),
    // What the pane is running now, which is what `running`-style presentation wants: a shell at a
    // prompt names itself, a job names itself, and neither is the directory the window was opened
    // in. A labelled window keeps the label's own "sh": its action says what it is, and the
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
    ...(cwd === undefined ? {} : { cwd }),
    ...(where === undefined ? {} : { where }),
    panes: [...record.panes],
    activePane: record.activePane,
    subagent: (session?.metadata?.subagentId?.trim() ?? "") !== "",
  };
};

/** The change's windows, presented. Rebuilds and persists the registry from the live host
 * sessions. */
export const listWindowsAsync = (changeId: string): Promise<PresentedWindow[]> =>
  withRegistryLock(async () => {
    const dir = await dirOf(changeId);
    const { live, host } = await liveFor(changeId);
    const records = rebuild(changeId, live);
    return records.map((record, index) => {
      // A window's label and status come from its active pane; a split window is still one tab.
      const session = host.get(record.activePane) ?? host.get(record.panes[0] ?? "");
      const stored = session === undefined ? undefined : statusOf(session.id, session.incarnation);
      // A stored value wins (`null` is an explicit clear); otherwise the host's OSC parse. A stale
      // `working` (a reporter that died mid-turn) presents as no status.
      const status = presentStatus(stored, session?.status);
      return presentWindow({ ...hostRaw(record, dir, session, status), index });
    });
  });

/** Every change's windows, in the one call the navigation column asks for. Registry entries for
 * changes that no longer exist are pruned, so the file does not grow forever. */
const allWindowsAsync = async (): Promise<Record<string, PresentedWindow[]>> => {
  const changeList = await Effect.runPromise(Effect.catch(listChanges(), () => Effect.succeed([])));
  const existing = new Set(changeList.map((change) => change.id));
  pruneRegistry(existing);
  const sessions = hostRunning() ? await (await hostClient()).list() : [];
  pruneStatuses(
    new Set(
      sessions.filter((session) => session.alive).map((session) => `${session.id}#${session.incarnation}`),
    ),
  );
  // A snapshot survives only while its session is live or its record asked to be kept open (a
  // frozen command window is still worth looking behind). Everything else — a dead incarnation,
  // a session that exited while detached — is pruned here, on the watcher's poll.
  const keptOpen = keptOpenPanes([...existing].map((changeId) => registryRecords(changeId)));
  pruneSnapshots(liveSnapshotKeys(sessions, keptOpen));
  const ids = new Set<string>(existing);
  for (const session of sessions) {
    if (session.alive && session.metadata?.change && existing.has(session.metadata.change))
      ids.add(session.metadata.change);
  }
  const result: Record<string, PresentedWindow[]> = {};
  for (const id of ids) result[id] = await listWindowsAsync(id);
  return result;
};

type RecordExtra = Pick<WindowRecord, "command" | "label" | "keepOpen" | "notify" | "harness">;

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
export const isKeptOpen = (changeId: string, paneSessionId: string): boolean =>
  registryRecords(changeId).some(
    (record) => record.keepOpen === true && record.panes.includes(paneSessionId),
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

/** Whether opening a window is the user's explicit creation — the new terminal becomes the active
 * one — or background work (an action run, a subagent) that must leave the current terminal
 * selected. A named intent rather than a boolean, so a call site reads as what it means. */
export type WindowIntent = "activate" | "background";

/** Rebuild, apply a patch, and persist. With `intent: "activate"` the window becomes the active
 * one and leads the row; with `intent: "background"` the existing selection is kept, and
 * `mergeRecords` leaves the first window active when the change had none (so the registry stays
 * usable). The order differs for the same reason the selection does: a window you opened is the
 * one you are looking at, so it belongs at the row's start, while background work — an action run,
 * a subagent — is news about a window you did not open and must not displace the ones you
 * arranged. Caller holds the registry lock. */
const persistWindow = async (
  changeId: string,
  id: string,
  intent: WindowIntent,
  patch: Partial<WindowRecord> = {},
): Promise<WindowRecord[]> => {
  const { live } = await liveFor(changeId);
  const base = rebuild(changeId, live);
  const present = base.some((record) => record.id === id)
    ? base
    : [
        ...base,
        {
          id,
          kind: "host" as const,
          panes: [id],
          activePane: id,
          active: false,
          activity: false,
          createdAt: new Date().toISOString(),
          ...patch,
        },
      ];
  const patched = present.map((record) => {
    if (record.id !== id) return intent === "activate" ? { ...record, active: false } : record;
    return intent === "activate"
      ? { ...record, ...patch, active: true, activity: false }
      : { ...record, ...patch };
  });
  if (intent !== "activate") return save(changeId, patched);
  return save(changeId, [
    ...patched.filter((record) => record.id === id),
    ...patched.filter((record) => record.id !== id),
  ]);
};

/** The host-session options a window beyond the defaults needs: a different working directory
 * (a subagent runs in its own directory), a change env seeded from the change's directory (not
 * the process cwd), extra environment, and extra metadata the host carries for discovery. */
type HostWindowOptions = {
  readonly cwd?: string;
  readonly envDir?: string;
  readonly env?: Record<string, string>;
  readonly metadata?: Record<string, string>;
  /** The harness profile key this pane was generated for. */
  readonly harness?: string;
};

/** What a pane's shell starts with: the generated environment and harness profile key, or the reason the
 * harness could not be resolved. */
export type EnvironmentPane = {
  readonly env?: Record<string, string>;
  readonly harness?: string;
  readonly warning?: string;
};

/** Resolve a pane's harness when — and only when — a window is actually being created. The
 * provider runs under the registry lock, so the environment and the record that names it cannot
 * disagree. */
export type EnvironmentPaneProvider = () => Promise<EnvironmentPane>;

/** Open a host window running `command` (or a shell). `intent` decides whether it takes the
 * active flag or leaves it. Caller holds the registry lock. */
const openHostWindow = async (
  changeId: string,
  dir: string,
  command: readonly string[],
  size: { readonly cols: number; readonly rows: number },
  intent: WindowIntent,
  extra: RecordExtra = {},
  options: HostWindowOptions = {},
): Promise<string> => {
  const id = freshId();
  // The first pane's session id is the window id: that pane's session stays stable across a
  // restart, so the registry rebuild re-associates the window by its first pane, and a split
  // pane gets its own id.
  await openPane(changeId, id, id, dir, command, size, options);
  await persistWindow(changeId, id, intent, extra);
  // A window that appears is said out loud, here rather than at the routes that open one: the
  // watcher compares sampled states, so a window created and gone inside one of its intervals
  // would never be mentioned and the pages would keep a tab for it. Announcing clears the
  // watcher's last sample, so its next look speaks whatever the state is by then.
  announce("windows");
  return id;
};

/** Open one pane (a host session) of a window and create and attach its screen. The metadata
 * names both the window and the pane, so the registry rebuild re-associates it and a split's
 * pane is not mistaken for a window of its own. */
const openPane = async (
  changeId: string,
  windowId: string,
  paneId: string,
  dir: string,
  command: readonly string[],
  size: { readonly cols: number; readonly rows: number },
  options: HostWindowOptions = {},
): Promise<void> => {
  const client = await hostClient();
  const { incarnation } = await client.open(paneId, {
    cwd: options.cwd ?? dir,
    command: [...command],
    cols: size.cols,
    rows: size.rows,
    env: { ...changeEnv(changeId, options.envDir ?? dir), ...options.env },
    metadata: {
      change: changeId,
      window: windowId,
      pane: paneId,
      ...(options.harness === undefined ? {} : { harness: options.harness }),
      ...options.metadata,
    },
  });
  // The screen exists for the pane's whole life, not only while a page is attached: a pane opened
  // with no page (a subagent, a command) is fed from the start, so a page attaching later gets a
  // serialize-and-send rather than a rebuild from the ring tail.
  await ensureScreen(changeId, paneId, incarnation, size).catch(() => undefined);
};

const listRecords = async (changeId: string): Promise<WindowRecord[]> => {
  const { live } = await liveFor(changeId);
  return rebuild(changeId, live);
};

/** A new interactive shell window. Returns the new record. */
/** Open the shell window and read it back: the body the two new-window entry points share. The
 * caller holds the registry lock. `here` is the directory the shell starts in when it is not the
 * change's own: the change env is still seeded from `changeRoot`, because the CLI finds its change
 * by that, whatever directory the shell is sitting in. */
const openShellWindow = async (
  changeId: string,
  changeRoot: string,
  size: { readonly cols: number; readonly rows: number },
  here?: string,
  pane?: EnvironmentPaneProvider,
): Promise<WindowRecord> => {
  const resolved = pane === undefined ? {} : await pane();
  const id = await openHostWindow(
    changeId,
    changeRoot,
    [shell()],
    size,
    "activate",
    resolved.harness === undefined ? {} : { harness: resolved.harness },
    {
      ...(here === undefined ? {} : { cwd: here, envDir: changeRoot }),
      ...(resolved.env === undefined ? {} : { env: resolved.env }),
      ...(resolved.harness === undefined ? {} : { harness: resolved.harness }),
    },
  );
  const records = await listRecords(changeId);
  const created = records.find((record) => record.id === id);
  if (created === undefined) throw new Error(`the new window ${id} vanished from the registry`);
  return created;
};

/** A new interactive shell window in `dir`. Returns the new record. */
export const newWindowAsync = (
  changeId: string,
  dir: string,
  size: { readonly cols: number; readonly rows: number } = { cols: 80, rows: 24 },
  pane?: EnvironmentPaneProvider,
  changeRoot?: string,
): Promise<WindowRecord> =>
  withRegistryLock(() =>
    openShellWindow(changeId, changeRoot ?? dir, size, changeRoot === undefined ? undefined : dir, pane),
  );

/** The directory the change's active pane is in: where its shell announced it is, else where that
 * pane was opened, else the change's own. The caller holds the registry lock. */
const hereIn = async (changeId: string, fallbackDir: string): Promise<string> => {
  const { live, host } = await liveFor(changeId);
  const active = rebuild(changeId, live).find((record) => record.active);
  if (active === undefined) return fallbackDir;
  const session = host.get(active.activePane) ?? host.get(active.panes[0] ?? "");
  return session?.workingDirectory ?? session?.cwd ?? fallbackDir;
};

/** Where the change's active pane is now, for a caller outside the registry lock (a harness
 * window's "current pane" directory). */
export const currentPaneDirectory = async (changeId: string, fallbackDir: string): Promise<string> =>
  withRegistryLock(() => hereIn(changeId, fallbackDir));

/** A new interactive shell where the active window is now, which is what "new terminal here"
 * means: a shell that has `cd`-ed somewhere gets its next one there, and a change with no window
 * yet gets `fallbackDir`. */
export const newWindowHereAsync = (
  changeId: string,
  fallbackDir: string,
  size: { readonly cols: number; readonly rows: number } = { cols: 80, rows: 24 },
  pane?: EnvironmentPaneProvider,
): Promise<WindowRecord> =>
  withRegistryLock(async () =>
    openShellWindow(changeId, fallbackDir, size, await hereIn(changeId, fallbackDir), pane),
  );

/** A host window running one command — the window a command action gets. Returns its id. */
export const newWindowRunningAsync = (
  changeId: string,
  dir: string,
  command: string,
  options: NewWindowOptions,
): Promise<string> =>
  withRegistryLock(() =>
    openHostWindow(
      changeId,
      options.cwd ?? dir,
      [shell(), "-c", command],
      { cols: 100, rows: 30 },
      options.intent ?? "background",
      {
        command,
        ...(options.announce?.label ? { label: options.announce.label } : {}),
        ...(options.keepOpen || options.announce?.notify ? { keepOpen: true } : {}),
        ...(options.announce ? { notify: options.announce.notify } : {}),
        ...(options.harness === undefined ? {} : { harness: options.harness }),
      },
      {
        ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
        ...(options.envDir === undefined ? {} : { envDir: options.envDir }),
        ...(options.env === undefined ? {} : { env: options.env }),
        ...(options.harness === undefined ? {} : { harness: options.harness }),
      },
    ),
  );

/** Open a subagent's host window: the working directory is the subagent's own (which, with the
 * harness's `--session-id`, is what resumes the same harness session on a reopen), the change env
 * carries `CORVI_SUBAGENT_ID` so the relay can identify itself, and the metadata carries
 * `subagentId` so the host list discovers it. */
export const newSubagentWindowAsync = (
  changeId: string,
  args: {
    readonly changeDir: string;
    readonly cwd: string;
    readonly subagentId: string;
    readonly label: string;
    readonly command: readonly string[];
    readonly env?: Record<string, string>;
    readonly harness?: string;
  },
): Promise<string> =>
  withRegistryLock(() =>
    openHostWindow(
      changeId,
      args.changeDir,
      args.command,
      { cols: 100, rows: 30 },
      "background",
      {
        command: args.command.join(" "),
        label: args.label,
        ...(args.harness === undefined ? {} : { harness: args.harness }),
      },
      {
        cwd: args.cwd,
        envDir: args.changeDir,
        env: { CORVI_SUBAGENT_ID: args.subagentId, ...args.env },
        harness: args.harness,
        metadata: { subagentId: args.subagentId },
      },
    ),
  );

export const newSubagentWindow = (
  changeId: string,
  args: Parameters<typeof newSubagentWindowAsync>[1],
): Effect.Effect<string, CommandFailure> =>
  Effect.tryPromise({ try: () => newSubagentWindowAsync(changeId, args), catch: asFailure });

/** Kill a subagent's host session and drop its pane, or the window if it was the last pane. */
const killHostWindowAsync = async (changeId: string, sessionId: string): Promise<void> =>
  withRegistryLock(async () => {
    const records = await listRecords(changeId);
    const record = records.find((r) => r.panes.includes(sessionId));
    if (record === undefined) {
      markClosed(sessionId);
      if (hostRunning()) await (await hostClient()).kill(sessionId).catch(() => undefined);
      return;
    }
    await closePaneUnlocked(changeId, record.id, sessionId);
  });

export const killHostWindow = (changeId: string, sessionId: string): Effect.Effect<void, CommandFailure> =>
  Effect.tryPromise({ try: () => killHostWindowAsync(changeId, sessionId), catch: asFailure });

/** A live subagent host session, as the subagent store sees it: the pane session id the page
 * renders (stable identity), the registry window id it focuses, the registry index when the
 * current rebuild has it, and its reported status. */
export type LiveSubagent = {
  /** The pane session id: what the embedded terminal attaches to. */
  readonly window: string;
  /** The registry window id, stable across a reorder or a rebuild. */
  readonly windowId: string;
  /** The window's position in the current strip, when it is in it. Omitted rather than guessed: an
   * index that is not this rebuild's would focus a different shutter. */
  readonly index?: number;
  readonly agentStatus?: "working" | "waiting";
};

/** The live subagent host sessions of a change, keyed by subagent id. A host that is not running
 * has none; presence is best-effort, never a request failure. Status comes from the CLI/HTTP
 * store first, then the host's own OSC parse. */
const liveSubagentsAsync = async (changeId: string): Promise<Map<string, LiveSubagent>> => {
  const map = new Map<string, LiveSubagent>();
  if (!hostRunning()) return map;
  const sessions = await (await hostClient()).list();
  // The index is the page's own: it comes from the same locked rebuild `listWindowsAsync` gives the
  // window strip, not from the raw persisted records (which a concurrent open could leave stale).
  const windows = await listWindowsAsync(changeId);
  const indexOf = new Map(windows.map((window, index) => [window.id, index]));
  for (const session of sessions) {
    if (!session.alive || session.metadata?.change !== changeId) continue;
    // A pane the user closed whose pty still lingers is not a live subagent: the window strip has
    // already dropped it (hostLive tombstones it), and this must agree with the strip.
    if (closedSessions.has(session.id)) continue;
    const subagentId = session.metadata?.subagentId?.trim();
    if (!subagentId) continue;
    const stored = statusOf(session.id, session.incarnation);
    const state = presentStatus(stored, session.status)?.state;
    const windowId = session.metadata?.window ?? session.id;
    const index = indexOf.get(windowId);
    map.set(subagentId, {
      window: session.id,
      windowId,
      ...(index === undefined ? {} : { index }),
      ...(state === "working" || state === "waiting" ? { agentStatus: state } : {}),
    });
  }
  return map;
};

export const liveSubagents = (changeId: string): Effect.Effect<Map<string, LiveSubagent>, CommandFailure> =>
  Effect.tryPromise({ try: () => liveSubagentsAsync(changeId), catch: asFailure });

/** Bring the window named by id to the front, under the registry lock. A window id is stable
 * across a reorder, so a caller that knows it (an explicit open) does not have to rely on a
 * position another read computed. A missing window is a failure, not a silent no-op: the caller
 * asked for something that is not there. */
export const selectWindowByIdAsync = (changeId: string, windowId: string): Promise<void> =>
  withRegistryLock(async () => {
    const records = await listRecords(changeId);
    if (!records.some((record) => record.id === windowId)) {
      throw new Error(`no window ${windowId} in change ${changeId}`);
    }
    save(
      changeId,
      records.map((record) => ({
        ...record,
        active: record.id === windowId,
        activity: record.id === windowId ? false : record.activity,
      })),
    );
  });

export const moveWindowAsync = (changeId: string, from: number, to: number): Promise<void> =>
  withRegistryLock(async () => {
    const records = [...(await listRecords(changeId))];
    if (from < 0 || from >= records.length || to < 0 || to >= records.length || from === to) return;
    const [moved] = records.splice(from, 1);
    if (moved !== undefined) records.splice(to, 0, moved);
    save(changeId, records);
  });

/** Name a window, or clear the name back to the default. The name belongs to the window (the
 * registry's record), not to the shell backing it; a blank name is "use the default again". The
 * writer caps as the reader does, so a caller that skips the route cannot store a name the next
 * read would silently shrink. */
export const renameWindowAsync = (changeId: string, windowId: string, title: string): Promise<void> =>
  withRegistryLock(async () => {
    const records = await listRecords(changeId);
    if (!records.some((record) => record.id === windowId)) {
      throw new Error(`no window ${windowId} in change ${changeId}`);
    }
    const trimmed = title.trim().slice(0, WINDOW_TITLE_MAX);
    save(
      changeId,
      records.map((record) => {
        if (record.id !== windowId) return record;
        // `undefined` is dropped by the JSON writer, so a clear leaves no dead key in the file.
        return { ...record, title: trimmed === "" ? undefined : trimmed };
      }),
    );
  });

/** Split the window: a new pane in the active pane's directory, focused. `direction` is the
 * page's to compose (5b); the server records the pane and focuses it. Caller holds the lock. */
export const splitPaneAsync = (
  changeId: string,
  windowId: string,
  direction: "right" | "down",
  pane?: EnvironmentPaneProvider,
): Promise<string> =>
  withRegistryLock(async () => {
    void direction;
    const records = await listRecords(changeId);
    const record = records.find((entry) => entry.id === windowId);
    if (record === undefined || record.activePane === "") return "";
    const sessions = hostRunning() ? await (await hostClient()).list() : [];
    const active = sessions.find((session) => session.id === record.activePane);
    // A split opens where the shell is now, as the manual says: the announced cwd when it has one,
    // the directory the pane was opened in otherwise. The change env is seeded from the change's
    // own directory either way.
    const changeRoot = await dirOf(changeId);
    const cwd = active?.workingDirectory ?? active?.cwd ?? changeRoot;
    const paneId = freshId();
    const resolved = pane === undefined ? {} : await pane();
    // The pane's metadata names the window, so a rebuild adopts it the moment its session exists:
    // a crash between opening it and the focus save cannot orphan it.
    await openPane(
      changeId,
      windowId,
      paneId,
      cwd,
      [shell()],
      { cols: 100, rows: 30 },
      {
        envDir: changeRoot,
        ...(resolved.env === undefined ? {} : { env: resolved.env }),
        ...(resolved.harness === undefined ? {} : { harness: resolved.harness }),
      },
    );
    try {
      const after = await listRecords(changeId);
      save(
        changeId,
        after.map((entry) => {
          if (entry.id !== windowId) return { ...entry, active: false };
          const panes = entry.panes.includes(paneId) ? entry.panes : [...entry.panes, paneId];
          return { ...entry, panes, activePane: paneId, active: true, activity: false };
        }),
      );
    } catch (error) {
      // The session is live but could not be recorded; close it rather than leave a pane nothing
      // will show. A crash cannot be caught, but the adopt rule recovers the pane on the next read.
      markClosed(paneId);
      if (hostRunning()) await (await hostClient()).kill(paneId).catch(() => undefined);
      throw error;
    }
    // A pane that appears changes the change's window list, and can be gone again before the
    // watcher looks: same reason as a new window (`openHostWindow`).
    announce("windows");
    return paneId;
  });

/** Kill a pane and drop it from its window; the window goes too when it was the last pane. The
 * caller holds the registry lock (this is the shared half of close-pane and subagent close). */
const closePaneUnlocked = async (
  changeId: string,
  windowId: string,
  paneSessionId: string,
): Promise<void> => {
  // Tombstone before signalling: the pty can outlive `kill` (a process that ignores SIGHUP), and a
  // rebuild must not re-adopt it in the meantime.
  markClosed(paneSessionId);
  if (hostRunning()) await (await hostClient()).kill(paneSessionId).catch(() => undefined);
  const records = await listRecords(changeId);
  const record = records.find((entry) => entry.id === windowId);
  if (record === undefined) return;
  const panes = record.panes.filter((pane) => pane !== paneSessionId);
  if (panes.length === 0) {
    save(
      changeId,
      records.filter((entry) => entry.id !== windowId),
    );
    return;
  }
  const activePane = record.activePane === paneSessionId ? panes[0]! : record.activePane;
  save(
    changeId,
    records.map((entry) => (entry.id === windowId ? { ...entry, panes, activePane } : entry)),
  );
};

/** Close one pane; the window survives if it has another. */
export const closePaneAsync = (changeId: string, windowId: string, paneSessionId: string): Promise<void> =>
  withRegistryLock(() => closePaneUnlocked(changeId, windowId, paneSessionId));

/** Focus one pane of a window, and bring its window to the front. */
export const focusPaneAsync = (changeId: string, windowId: string, paneSessionId: string): Promise<void> =>
  withRegistryLock(async () => {
    const records = await listRecords(changeId);
    const record = records.find((entry) => entry.id === windowId);
    if (record === undefined || !record.panes.includes(paneSessionId)) return;
    save(
      changeId,
      records.map((entry) =>
        entry.id === windowId
          ? { ...entry, active: true, activity: false, activePane: paneSessionId }
          : { ...entry, active: false },
      ),
    );
  });

/** A change that exists and has no window: an answer for the socket route, not a fault. */
export class NoTerminalWindowError extends Error {}

/** The host session the change's socket attaches to. A caller that names a pane gets exactly
 * that pane: an absent one is refused rather than silently falling through to the active window,
 * because a stale identity (a subagent's closed window, a pane whose tab is gone) must never carry
 * keystrokes into an unrelated session. A caller that names no pane gets the active window's active
 * pane, and a change with no window at all is refused: a window is created only by an explicit
 * open, and a page arriving at a terminal is not one. */
export const activeHostPane = (changeId: string, sessionId?: string): Promise<string> =>
  withRegistryLock(async () => {
    const records = await listRecords(changeId);
    if (sessionId !== undefined) {
      if (records.some((record) => record.panes.includes(sessionId))) return sessionId;
      throw new Error(`no live pane ${sessionId} in change ${changeId}`);
    }
    const active = records.find((record) => record.active) ?? records[0];
    if (active !== undefined && active.activePane !== "") return active.activePane;
    throw new NoTerminalWindowError("no terminal window in this change");
  });

/** The change's active pane, opening a shell window when the change has none. Finding and opening
 * are one registry step, so two callers arriving together cannot each open one: the second sees
 * the first's window and takes it. This is the one entry point that opens a window nobody asked
 * for, and it is for background work that needs somewhere to deliver — never for attaching. */
export const ensureActiveHostWindowAsync = (
  changeId: string,
  dir: string,
  size: { readonly cols: number; readonly rows: number },
  pane?: EnvironmentPaneProvider,
): Promise<string> =>
  withRegistryLock(async () => {
    const records = await listRecords(changeId);
    const active = records.find((record) => record.active) ?? records[0];
    if (active !== undefined && active.activePane !== "") return active.activePane;
    const resolved = pane === undefined ? {} : await pane();
    return openHostWindow(
      changeId,
      dir,
      [shell()],
      size,
      "activate",
      resolved.harness === undefined ? {} : { harness: resolved.harness },
      {
        ...(resolved.env === undefined ? {} : { env: resolved.env }),
        ...(resolved.harness === undefined ? {} : { harness: resolved.harness }),
      },
    );
  });

/** A warning rendered inertly for a pane: a shell comment with no newline, and no control
 * characters that could end the comment or the line. It is shown, never submitted. */
export const inertWarningLine = (text: string): string =>
  // Kill any half-typed line, then show and submit a comment: the next typed command starts on a
  // clean line, and the warning itself never runs. `!` is stripped because a shell may expand it
  // from history even inside a comment.
  `\u0015# ${text.replace(/[!\r\n\u0000-\u001f\u007f]/g, " ")}\r`;

/** Write a warning into the pane just created, never whichever pane happens to be active later. */
export const writeToPane = async (paneSessionId: string, text: string): Promise<boolean> =>
  writeToHostWindow(paneSessionId, inertWarningLine(text));

/** Write raw bytes to a host window's pty; `false` when the window is gone. */
export const writeToHostWindow = async (sessionId: string, data: string): Promise<boolean> => {
  const client = await hostClient();
  return client.write(sessionId, data);
};

/** Kill every host session of a change and forget its registry entry — a completed or cancelled
 * change has no terminals. */
export const stopHostTerminals = (changeId: string): Promise<void> =>
  withRegistryLock(async () => {
    if (hostRunning()) {
      const client = await hostClient();
      for (const session of await client.list()) {
        if (session.metadata?.change !== changeId) continue;
        markClosed(session.id);
        await client.kill(session.id).catch(() => undefined);
      }
    }
    removeRecords(changeId);
  });

// --- Effect wrappers for the routes --------------------------------------------------------------

export const listWindows = (changeId: string): Effect.Effect<PresentedWindow[], CommandFailure> =>
  Effect.tryPromise({ try: () => listWindowsAsync(changeId), catch: asFailure });

export const allWindows = (): Effect.Effect<Record<string, PresentedWindow[]>, CommandFailure> =>
  Effect.tryPromise({ try: () => allWindowsAsync(), catch: asFailure });

export const newWindow = (
  changeId: string,
  dir: string,
  pane?: EnvironmentPaneProvider,
  changeRoot?: string,
): Effect.Effect<string, CommandFailure> =>
  Effect.tryPromise({
    try: async () => (await newWindowAsync(changeId, dir, undefined, pane, changeRoot)).activePane,
    catch: asFailure,
  });

export const newWindowHere = (
  changeId: string,
  dir: string,
  pane?: EnvironmentPaneProvider,
): Effect.Effect<string, CommandFailure> =>
  Effect.tryPromise({
    try: async () => (await newWindowHereAsync(changeId, dir, undefined, pane)).activePane,
    catch: asFailure,
  });

export const ensureActiveHostWindow = (
  changeId: string,
  dir: string,
  size: { readonly cols: number; readonly rows: number },
  pane?: EnvironmentPaneProvider,
): Effect.Effect<string, CommandFailure> =>
  Effect.tryPromise({ try: () => ensureActiveHostWindowAsync(changeId, dir, size, pane), catch: asFailure });

export const selectWindowById = (changeId: string, windowId: string): Effect.Effect<void, CommandFailure> =>
  Effect.tryPromise({ try: () => selectWindowByIdAsync(changeId, windowId), catch: asFailure });

export const moveWindow = (changeId: string, from: number, to: number): Effect.Effect<void, CommandFailure> =>
  Effect.tryPromise({ try: () => moveWindowAsync(changeId, from, to), catch: asFailure });

export const renameWindow = (
  changeId: string,
  windowId: string,
  title: string,
): Effect.Effect<void, CommandFailure> =>
  Effect.tryPromise({ try: () => renameWindowAsync(changeId, windowId, title), catch: asFailure });

export const splitPane = (
  changeId: string,
  windowId: string,
  direction: "right" | "down",
  pane?: EnvironmentPaneProvider,
): Effect.Effect<string, CommandFailure> =>
  Effect.tryPromise({
    try: () => splitPaneAsync(changeId, windowId, direction, pane),
    catch: asFailure,
  });

export const closePane = (
  changeId: string,
  windowId: string,
  paneSessionId: string,
): Effect.Effect<void, CommandFailure> =>
  Effect.tryPromise({ try: () => closePaneAsync(changeId, windowId, paneSessionId), catch: asFailure });

export const focusPane = (
  changeId: string,
  windowId: string,
  paneSessionId: string,
): Effect.Effect<void, CommandFailure> =>
  Effect.tryPromise({ try: () => focusPaneAsync(changeId, windowId, paneSessionId), catch: asFailure });
