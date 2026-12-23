/**
 * The change's windows: the registry merged with the live host sessions, and the mutations the
 * routes expose.
 *
 * Interactive terminals, script runs and subagents are all `host` windows (a session id in the
 * terminal host). The registry gives them one ordered, labelled, active-flagged list per change,
 * and the same pure presenter draws them.
 *
 * Reads rebuild the registry from the live set, so a server restart loses nothing and duplicates
 * nothing.
 */
import { Effect } from "effect";

import type { CommandFailure, NewWindowOptions } from "@corvi/terminals/model";
import { SUBAGENTS_ENV } from "@corvi/contracts/change-workflow";
import { QUESTIONS_ENV } from "@corvi/contracts/questions";
import { WINDOW_TITLE_MAX } from "@corvi/contracts/terminal";
import { announce } from "../../capabilities/bus.ts";
import {
  DEFAULT_CONTAINER_PROFILE,
  LOCAL_WORKER,
  type PlacementDto,
  type RunnerTargetDto,
  type WorkerId,
} from "@corvi/contracts/runners";
import {
  clientOfSession,
  listSessions,
  rememberSession,
  workerClient,
  workerConnected,
} from "@corvi/terminals/node/workers";
import { ensureScreen } from "@corvi/terminals/node/session";
import { paneSettingsOfId } from "../../change-workflow/server/paneSettings.ts";
import { QUESTIONS_METADATA } from "../../questions/server/mode.ts";
import { liveStatusOf, reportedAtOf, statusOf } from "./status.ts";
import { describeOwner, ownerKey, sessionOwnerKey, type TerminalOwner } from "./owner.ts";
import { type PresentedWindow } from "./presenter.ts";
import {
  rebuild,
  records as registryRecords,
  remove as removeRecords,
  save,
  withRegistryLock,
  withSuccessorActive,
  type WindowRecord,
} from "./registry.ts";
import {
  paneEnv,
  paneEnvironment,
  dirOf,
  freshId,
  isClosedSession,
  markClosed,
  placeOf,
  shell,
  terminalSocketPath,
  whereOf,
} from "./window-env.ts";

import {
  allWindowsAsync,
  asFailure,
  isKeptOpen,
  liveFor,
  listWindowsAsync,
  endedRunsAsync,
  CONTAINER_METADATA,
  POOL_METADATA,
  ENDED_RUN_METADATA,
  RUN_METADATA,
  SETUP_METADATA,
  setupRunsAsync,
  type SetupRun,
  type EndedRun,
  type RecordExtra,
} from "./window-reads.ts";
import { HARNESSES } from "../../harnesses/registry.ts";
import { awayStateOf } from "../../workers/server/agentState.ts";
import { containerSession, placementFor, PlacementRefused, remoteSession, settleHome } from "./placing.ts";
import { holdHome, inTurn } from "../../workers/server/handover.ts";
import { homeWorkerOf } from "../../workers/server/homes.ts";
import { recordEvent } from "../../event-log/server/record.ts";
import { SCRIPT_METADATA, terminalName } from "../../event-log/server/terminal-name.ts";

export { placeOf, terminalSocketPath, whereOf };

/** Whether opening a window is the user's explicit creation — the new terminal becomes the active
 * one — or background work (a script run, a subagent) that must leave the current terminal
 * selected. A named intent rather than a boolean, so a call site reads as what it means. */
export type WindowIntent = "activate" | "background";

/** Rebuild, apply a patch, and persist. With `intent: "activate"` the window becomes the active
 * one and leads the row; with `intent: "background"` the existing selection is kept, and
 * `mergeRecords` leaves the first window active when the change had none (so the registry stays
 * usable). The order differs for the same reason the selection does: a window you opened is the
 * one you are looking at, so it belongs at the row's start, while background work — a script run,
 * a subagent — is news about a window you did not open and must not displace the ones you
 * arranged. Caller holds the registry lock. */
const persistWindow = async (
  owner: TerminalOwner,
  id: string,
  intent: WindowIntent,
  patch: Partial<WindowRecord> = {},
): Promise<WindowRecord[]> => {
  const { live } = await liveFor(ownerKey(owner));
  const base = rebuild(ownerKey(owner), live, workerConnected);
  const present = base.some((record) => record.id === id)
    ? base
    : [
        ...base,
        {
          id,
          worker: LOCAL_WORKER,
          backend: "host" as const,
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
  if (intent !== "activate") return save(ownerKey(owner), patched);
  return save(ownerKey(owner), [
    ...patched.filter((record) => record.id === id),
    ...patched.filter((record) => record.id !== id),
  ]);
};

/** The host-session options a window beyond the defaults needs: a different working directory
 * (a subagent runs in its own directory), a change env seeded from the change's directory (not
 * the process cwd), extra environment, and extra metadata the host carries for discovery. */
type HostWindowOptions = {
  /** Where the window's sessions run, when the caller knows: beside a pane that already runs
   * there. Absent, the window is placed (`placementFor`). */
  readonly placement?: Placement;
  /** What the request asks about where it runs, over the change's and the settings' own. */
  readonly runner?: RunnerTargetDto;
  readonly cwd?: string;
  readonly envDir?: string;
  readonly env?: Record<string, string>;
  readonly metadata?: Record<string, string>;
  /** The harness profile key this pane was generated for. */
  readonly harness?: string;
  /** The agent program this pane was launched directly as. */
  readonly agent?: string;
  /** The harness a subagent's pane runs. */
  readonly subagentOn?: string;
  /** The agent session the pane is opened to resume. */
  readonly agentSession?: NewWindowOptions["agentSession"];
};

/** The worker a window's sessions run on, the backend there, and the container profile. */
type Placement = PlacementDto;

const LOCAL_HOST: Placement = { worker: LOCAL_WORKER, backend: "host" };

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
  owner: TerminalOwner,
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
  // Placed before anything is opened: a window that cannot run where it was asked is not opened
  // somewhere else.
  const placement = options.placement ?? (await placementFor(owner, options.runner));
  const incarnation = await openPane(owner, id, id, dir, command, size, { ...options, placement });
  await persistWindow(owner, id, intent, {
    ...extra,
    ...placement,
    // Known before its reporter speaks: opencode names its session only at the first prompt.
    ...(options.agentSession === undefined
      ? {}
      : { agentSessions: [{ pane: id, incarnation, ...options.agentSession }] }),
  });
  // A window that appears is said out loud, here rather than at the routes that open one: the
  // watcher compares sampled states, so a window created and gone inside one of its intervals
  // would never be mentioned and the pages would keep a tab for it. Announcing clears the
  // watcher's last sample, so its next look speaks whatever the state is by then.
  announce("windows");
  return id;
};

/** The harness whose program a pane is opened to run as an agent, or undefined for a shell or a
 * script. */
const agentHarnessOf = (options: HostWindowOptions): string | undefined =>
  options.agent ?? options.subagentOn;

/** Whether a harness's agent can run on another machine: its state can be given to a worker there. */
export const agentRunsAway = async (agentOn: string): Promise<boolean> => {
  const harness = HARNESSES.get(agentOn);
  return harness !== undefined && (await awayStateOf(harness)) !== undefined;
};

/** Refuse an agent on a worker of another machine whose harness's state cannot be given to it. Throws
 * `PlacementRefused`. */
export const refuseAgentAway = async (worker: WorkerId, agentOn: string): Promise<void> => {
  if (worker !== LOCAL_WORKER && !(await agentRunsAway(agentOn)))
    throw new PlacementRefused({
      reason: "AgentStateNotDelivered",
      message: `an agent runs with the login and settings of this machine, and ${HARNESSES.get(agentOn)?.label ?? agentOn} keeps them where Corvi cannot give them to another machine: run it on this machine, or open a shell or run a script there`,
    });
};

/** Open one pane (a host session) of a window, create and attach its screen, and answer its
 * incarnation. The metadata
 * names both the window and the pane, so the registry rebuild re-associates it and a split's
 * pane is not mistaken for a window of its own. */
const openPane = async (
  owner: TerminalOwner,
  windowId: string,
  paneId: string,
  dir: string,
  command: readonly string[],
  size: { readonly cols: number; readonly rows: number },
  options: HostWindowOptions = {},
): Promise<number> => {
  const placement = options.placement ?? LOCAL_HOST;
  if (owner.role !== "change") return openPlacedPane(owner, windowId, paneId, dir, command, size, options);
  // The change's checkouts are where the session will run before it opens: moved there when
  // nothing runs where they are, and the session refused when something does. They are not
  // taken back for want of a session while this one is being opened.
  const agentOn = agentHarnessOf(options);
  if (agentOn !== undefined) await refuseAgentAway(placement.worker, agentOn);
  const release = holdHome(owner.changeId);
  try {
    await settleHome(owner, placement);
    const incarnation = await openPlacedPane(owner, windowId, paneId, dir, command, size, options);
    if (placement.worker !== LOCAL_WORKER) await refuseIfLeft(owner.changeId, placement.worker, paneId);
    return incarnation;
  } finally {
    release();
  }
};

/** End a session that opened on a worker the change's checkouts have left meanwhile: the worker was
 * given up, or the change completed, and neither waits for an opening. Looked at in the change's
 * turn, after whatever was deciding that. Throws `PlacementRefused`. */
const refuseIfLeft = (changeId: string, worker: WorkerId, paneId: string): Promise<void> =>
  inTurn(changeId, async () => {
    if (homeWorkerOf(changeId) === worker) return;
    // On that worker, without looking for it: a look asks every worker, and one that fails finds none.
    markClosed(paneId, worker);
    await workerClient(worker)
      .then((client) => client.kill(paneId))
      .catch(() => undefined);
    throw new PlacementRefused({
      reason: "NoMatchingWorker",
      message:
        "the change's checkouts are not on that machine any more: it was given up, or the change ended",
    });
  });

const openPlacedPane = async (
  owner: TerminalOwner,
  windowId: string,
  paneId: string,
  dir: string,
  command: readonly string[],
  size: { readonly cols: number; readonly rows: number },
  options: HostWindowOptions,
): Promise<number> => {
  const placement = options.placement ?? LOCAL_HOST;
  const { worker, backend } = placement;
  const client = await workerClient(worker);
  // Every pane of a change carries where its questions go and where it delegates, so a harness typed
  // into a plain shell gets the same tools and notices. A subagent's pane does not: its questions
  // are its replies to its orchestrator, and how it does its task is its own.
  const settings =
    owner.role === "change" && options.metadata?.subagentId === undefined
      ? await Effect.runPromise(paneSettingsOfId(owner.changeId))
      : undefined;
  const own = {
    ...(settings?.questions === "corvi" ? { [QUESTIONS_ENV]: "corvi" } : {}),
    ...(settings?.subagents === undefined ? {} : { [SUBAGENTS_ENV]: settings.subagents }),
    ...options.env,
  };
  const metadata = options.metadata ?? {};
  const cwd = options.cwd ?? dir;
  // A container is given what Corvi sets for the pane, never this machine's own environment.
  const inContainer =
    backend !== "container"
      ? undefined
      : await containerSession({
          owner,
          paneId,
          profile: placement.container,
          dir: options.envDir ?? dir,
          cwd,
          command,
          own,
        });
  // A worker on another machine has the change at a place of its own, and its own `corvi`.
  const elsewhere =
    worker === LOCAL_WORKER
      ? undefined
      : await remoteSession({
          owner,
          worker,
          dir: options.envDir ?? dir,
          cwd,
          command,
          own,
          ...(agentHarnessOf(options) === undefined ? {} : { agentOn: agentHarnessOf(options) }),
        });
  const { incarnation } = await client.open(paneId, {
    cwd: elsewhere?.cwd ?? inContainer?.cwd ?? cwd,
    command: elsewhere?.command ?? inContainer?.command ?? [...command],
    cols: size.cols,
    rows: size.rows,
    environment:
      elsewhere?.environment ??
      inContainer?.environment ??
      paneEnvironment(worker, owner, options.envDir ?? dir, own),
    backend,
    ...(inContainer === undefined ? {} : { container: inContainer.container }),
    metadata: {
      ...(inContainer === undefined
        ? {}
        : { [CONTAINER_METADATA]: placement.container ?? DEFAULT_CONTAINER_PROFILE }),
      ...(placement.pool === undefined ? {} : { [POOL_METADATA]: placement.pool }),
      // The owner's key, under the field's name from before owners existed (`./owner.ts`).
      change: ownerKey(owner),
      window: windowId,
      pane: paneId,
      ...(options.harness === undefined ? {} : { harness: options.harness }),
      ...(options.agent === undefined ? {} : { agent: options.agent }),
      ...(settings === undefined ? {} : { [QUESTIONS_METADATA]: settings.questions }),
      ...options.metadata,
    },
  });
  rememberSession(paneId, worker);
  recordEvent({
    kind: "terminal.opened",
    ...(owner.role === "change" ? { change: owner.changeId } : { workspace: owner.workspace }),
    window: windowId,
    title: `${terminalName({ ...metadata, ...(options.agent === undefined ? {} : { agent: options.agent }) })} opened`,
  });
  // The screen exists for the pane's whole life, not only while a page is attached: a pane opened
  // with no page (a subagent, a command) is fed from the start, so a page attaching later gets a
  // serialize-and-send rather than a rebuild from the ring tail.
  const key = ownerKey(owner);
  await ensureScreen(worker, paneId, incarnation, size, (end) => isKeptOpen(key, paneId, end)).catch(
    () => undefined,
  );
  return incarnation;
};

const listRecords = async (owner: TerminalOwner): Promise<WindowRecord[]> => {
  const { live } = await liveFor(ownerKey(owner));
  return rebuild(ownerKey(owner), live, workerConnected);
};

/** A new interactive shell window. Returns the new record. */
/** Open the shell window and read it back: the body the two new-window entry points share. The
 * caller holds the registry lock. `here` is the directory the shell starts in when it is not the
 * change's own: the change env is still seeded from `changeRoot`, because the CLI finds its change
 * by that, whatever directory the shell is sitting in. */
const openShellWindow = async (
  owner: TerminalOwner,
  changeRoot: string,
  size: { readonly cols: number; readonly rows: number },
  here?: string,
  pane?: EnvironmentPaneProvider,
  runner?: RunnerTargetDto,
): Promise<WindowRecord> => {
  const resolved = pane === undefined ? {} : await pane();
  const id = await openHostWindow(
    owner,
    changeRoot,
    [shell()],
    size,
    "activate",
    resolved.harness === undefined ? {} : { harness: resolved.harness },
    {
      ...(here === undefined ? {} : { cwd: here, envDir: changeRoot }),
      ...(resolved.env === undefined ? {} : { env: resolved.env }),
      ...(resolved.harness === undefined ? {} : { harness: resolved.harness }),
      ...(runner === undefined ? {} : { runner }),
    },
  );
  const records = await listRecords(owner);
  const created = records.find((record) => record.id === id);
  if (created === undefined) throw new Error(`the new window ${id} vanished from the registry`);
  return created;
};

/** A new interactive shell window in `dir`. Returns the new record. */
export const newWindowAsync = (
  owner: TerminalOwner,
  dir: string,
  size: { readonly cols: number; readonly rows: number } = { cols: 80, rows: 24 },
  pane?: EnvironmentPaneProvider,
  changeRoot?: string,
  runner?: RunnerTargetDto,
): Promise<WindowRecord> =>
  withRegistryLock(() =>
    openShellWindow(owner, changeRoot ?? dir, size, changeRoot === undefined ? undefined : dir, pane, runner),
  );

/** The directory the change's active pane is in: where its shell announced it is, else where that
 * pane was opened, else the change's own. The caller holds the registry lock. */
const hereIn = async (owner: TerminalOwner, fallbackDir: string): Promise<string> => {
  const { live, host } = await liveFor(ownerKey(owner));
  const active = rebuild(ownerKey(owner), live, workerConnected).find((record) => record.active);
  if (active === undefined) return fallbackDir;
  const session = host.get(active.activePane) ?? host.get(active.panes[0] ?? "");
  return session?.workingDirectory ?? session?.cwd ?? fallbackDir;
};

/** Where the change's active pane is now, for a caller outside the registry lock (a harness
 * window's "current pane" directory). */
export const currentPaneDirectory = async (owner: TerminalOwner, fallbackDir: string): Promise<string> =>
  withRegistryLock(() => hereIn(owner, fallbackDir));

/** A new interactive shell where the active window is now, which is what "new terminal here"
 * means: a shell that has `cd`-ed somewhere gets its next one there, and a change with no window
 * yet gets `fallbackDir`. */
export const newWindowHereAsync = (
  owner: TerminalOwner,
  fallbackDir: string,
  size: { readonly cols: number; readonly rows: number } = { cols: 80, rows: 24 },
  pane?: EnvironmentPaneProvider,
  runner?: RunnerTargetDto,
): Promise<WindowRecord> =>
  withRegistryLock(async () =>
    openShellWindow(owner, fallbackDir, size, await hereIn(owner, fallbackDir), pane, runner),
  );

/** A host window running one command — the window a script gets. Returns its id. */
export const newWindowRunningAsync = (
  owner: TerminalOwner,
  dir: string,
  command: string,
  options: NewWindowOptions,
): Promise<string> =>
  withRegistryLock(() =>
    openHostWindow(
      owner,
      options.cwd ?? dir,
      [shell(), "-c", command],
      { cols: 100, rows: 30 },
      options.intent ?? "background",
      {
        command,
        ...(options.announce?.label ? { label: options.announce.label } : {}),
        ...(options.keepOpen ? { keepOpen: options.keepOpen } : {}),
        ...(options.announce ? { notify: options.announce.notify } : {}),
        ...(options.harness === undefined ? {} : { harness: options.harness }),
      },
      {
        ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
        ...(options.envDir === undefined ? {} : { envDir: options.envDir }),
        ...(options.env === undefined ? {} : { env: options.env }),
        ...(options.harness === undefined ? {} : { harness: options.harness }),
        ...(options.agent === undefined ? {} : { agent: options.agent }),
        ...(options.agentSession === undefined ? {} : { agentSession: options.agentSession }),
        ...(options.runner === undefined ? {} : { runner: options.runner }),
        // A window that always stays says how it ended itself; one that may go leaves its name with
        // the session, which is what is left to announce. A run that calls you only on failure has
        // no success to announce: its failure keeps the window.
        metadata: {
          ...(options.agent === undefined ? { [RUN_METADATA]: "1" } : {}),
          ...(options.announce?.notify === true && options.keepOpen !== true
            ? { [ENDED_RUN_METADATA]: options.announce.label }
            : {}),
          ...(options.announce === undefined || options.agent !== undefined
            ? {}
            : { [SCRIPT_METADATA]: options.announce.label }),
          ...(options.setup === undefined
            ? {}
            : { [SETUP_METADATA.label]: options.setup.label, [SETUP_METADATA.key]: options.setup.key }),
        },
      },
    ),
  );

/** The environment a subagent's window runs in: the pane's environment (`paneEnv`) with the
 * subagent's id and its harness profile's variables over it. Its PATH is where the program is
 * looked up: the pty sets this environment before `execvp`. */
export const subagentWindowEnv = (
  owner: TerminalOwner,
  args: { readonly changeDir: string; readonly subagentId: string; readonly env?: Record<string, string> },
): Record<string, string> => paneEnv(owner, args.changeDir, subagentOwnEnv(args));

const subagentOwnEnv = (args: {
  readonly subagentId: string;
  readonly env?: Record<string, string>;
}): Record<string, string> => ({ CORVI_SUBAGENT_ID: args.subagentId, ...args.env });

/** Open a subagent's host window: the working directory is the subagent's own (which, with the
 * harness's `--session-id`, is what resumes the same harness session on a reopen), the change env
 * carries `CORVI_SUBAGENT_ID` so the relay can identify itself (`subagentWindowEnv` is the whole
 * environment that makes), and the metadata carries `subagentId` so the host list discovers it. */
export const newSubagentWindowAsync = (
  owner: TerminalOwner,
  args: {
    readonly changeDir: string;
    readonly cwd: string;
    readonly subagentId: string;
    readonly label: string;
    readonly command: readonly string[];
    readonly env?: Record<string, string>;
    readonly harness?: string;
    /** The harness it runs, by its id: what its state on another machine is asked of. */
    readonly on?: string;
    /** Where it runs, as its starter placed it. */
    readonly placement?: PlacementDto;
  },
): Promise<string> =>
  withRegistryLock(() =>
    openHostWindow(
      owner,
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
        env: subagentOwnEnv(args),
        harness: args.harness,
        ...(args.on === undefined ? {} : { subagentOn: args.on }),
        ...(args.placement === undefined ? {} : { placement: args.placement }),
        metadata: { subagentId: args.subagentId },
      },
    ),
  );

export const newSubagentWindow = (
  owner: TerminalOwner,
  args: Parameters<typeof newSubagentWindowAsync>[1],
): Effect.Effect<string, CommandFailure> =>
  Effect.tryPromise({ try: () => newSubagentWindowAsync(owner, args), catch: asFailure });

/** Close a session at the user's or Corvi's own request. One that still lives gets a tombstone
 * first: its pty can outlive `kill` (a process that ignores SIGHUP), a rebuild must not re-adopt it in
 * the meantime, and its end is no failure. One that ended by itself keeps that end, with its exit code;
 * it needs no tombstone, being shown only while its window's record lists it. One no worker lists
 * gets a tombstone on the worker its window `recorded`, should that worker list it again. */
const closeSession = async (sessionId: string, recorded?: WorkerId): Promise<void> => {
  const session = (await listSessions().catch(() => [])).find((entry) => entry.id === sessionId);
  if (session === undefined) {
    if (recorded !== undefined) markClosed(sessionId, recorded);
    return;
  }
  if (!session.alive) return;
  markClosed(sessionId, session.worker);
  const client = await workerClient(session.worker);
  await client.kill(sessionId).catch(() => undefined);
};

/** Kill a subagent's host session and drop its pane, or the window if it was the last pane. */
const killHostWindowAsync = async (owner: TerminalOwner, sessionId: string): Promise<void> =>
  withRegistryLock(async () => {
    const records = await listRecords(owner);
    const record = records.find((r) => r.panes.includes(sessionId));
    if (record === undefined) {
      await closeSession(sessionId);
      return;
    }
    await closePaneUnlocked(owner, record.id, sessionId);
  });

export const killHostWindow = (
  owner: TerminalOwner,
  sessionId: string,
): Effect.Effect<void, CommandFailure> =>
  Effect.tryPromise({ try: () => killHostWindowAsync(owner, sessionId), catch: asFailure });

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
  /** When the reporter last reported `agentStatus`. */
  readonly agentStatusAt?: string;
  /** What the reporter said with `agentStatus`: the first sentence of the last answer, or what
   * the agent waits on. */
  readonly agentMessage?: string;
  /** The pane waits on a prompt of its own (a permission prompt): whatever is typed into it
   * answers that prompt. Only set with `waiting`, and only by a reporter that knows. */
  readonly agentBlocked?: boolean;
  /** When the reporter last reported anything, even a status no longer presented (a `working`
   * whose heartbeat stopped arriving): the difference between a reporter that never spoke and one
   * that went quiet. */
  readonly agentReportedAt?: string;
};

/** The live subagent host sessions of a change, keyed by subagent id. A host that is not running
 * has none; presence is best-effort, never a request failure. Status comes from the CLI/HTTP
 * store first, then the host's own OSC parse. */
const liveSubagentsAsync = async (owner: TerminalOwner): Promise<Map<string, LiveSubagent>> => {
  const map = new Map<string, LiveSubagent>();
  const sessions = await listSessions();
  // The index is the page's own: it comes from the same locked rebuild `listWindowsAsync` gives the
  // window strip, not from the raw persisted records (which a concurrent open could leave stale).
  const windows = await listWindowsAsync(owner);
  const indexOf = new Map(windows.map((window, index) => [window.id, index]));
  for (const session of sessions) {
    if (!session.alive || sessionOwnerKey(session) !== ownerKey(owner)) continue;
    // A pane the user closed whose pty still lingers is not a live subagent: the window strip has
    // already dropped it (hostLive tombstones it), and this must agree with the strip.
    if (isClosedSession(session.id)) continue;
    const subagentId = session.metadata?.subagentId?.trim();
    if (!subagentId) continue;
    const status = liveStatusOf(
      statusOf(session.id, session.incarnation),
      session.status,
      reportedAtOf(session.id, session.incarnation),
    );
    const windowId = session.metadata?.window ?? session.id;
    const index = indexOf.get(windowId);
    map.set(subagentId, {
      window: session.id,
      windowId,
      ...(index === undefined ? {} : { index }),
      ...status,
    });
  }
  return map;
};

export const liveSubagents = (
  owner: TerminalOwner,
): Effect.Effect<Map<string, LiveSubagent>, CommandFailure> =>
  Effect.tryPromise({ try: () => liveSubagentsAsync(owner), catch: asFailure });

/** How a subagent's last host session ended, as the host retains it: when, and with which exit
 * code or signal. The host keeps a bounded number of ended sessions, and none across its own
 * restart, so an older end may not be known. */
export type EndedSubagent = {
  readonly at?: string;
  readonly exitCode?: number;
  readonly signal?: number;
};

const endedSubagentsAsync = async (owner: TerminalOwner): Promise<Map<string, EndedSubagent>> => {
  const map = new Map<string, EndedSubagent>();
  const key = ownerKey(owner);
  for (const session of await listSessions()) {
    if (session.alive || sessionOwnerKey(session) !== key) continue;
    const subagentId = session.metadata?.subagentId?.trim();
    if (!subagentId) continue;
    // The most recent end is the one that matters: an earlier window of the same subagent ended
    // before the current turn began.
    const known = map.get(subagentId);
    if (known !== undefined && (known.at ?? "") >= (session.exitedAt ?? "")) continue;
    map.set(subagentId, {
      ...(session.exitedAt === undefined ? {} : { at: session.exitedAt }),
      ...(session.exitCode === undefined ? {} : { exitCode: session.exitCode }),
      ...(session.signal === undefined ? {} : { signal: session.signal }),
    });
  }
  return map;
};

/** The ended host sessions of a change's subagents, keyed by subagent id: the latest end of each.
 * A host that is not running knows none. */
export const endedSubagents = (
  owner: TerminalOwner,
): Effect.Effect<Map<string, EndedSubagent>, CommandFailure> =>
  Effect.tryPromise({ try: () => endedSubagentsAsync(owner), catch: asFailure });

/** Bring the window named by id to the front, under the registry lock. A window id is stable
 * across a reorder, so a caller that knows it (an explicit open) does not have to rely on a
 * position another read computed. A missing window is a failure, not a silent no-op: the caller
 * asked for something that is not there. */
export const selectWindowByIdAsync = (owner: TerminalOwner, windowId: string): Promise<void> =>
  withRegistryLock(async () => {
    const records = await listRecords(owner);
    if (!records.some((record) => record.id === windowId)) {
      throw new Error(`no window ${windowId} in ${describeOwner(owner)}`);
    }
    save(
      ownerKey(owner),
      records.map((record) => ({
        ...record,
        active: record.id === windowId,
        activity: record.id === windowId ? false : record.activity,
      })),
    );
  });

export const moveWindowAsync = (owner: TerminalOwner, from: number, to: number): Promise<void> =>
  withRegistryLock(async () => {
    const records = [...(await listRecords(owner))];
    if (from < 0 || from >= records.length || to < 0 || to >= records.length || from === to) return;
    const [moved] = records.splice(from, 1);
    if (moved !== undefined) records.splice(to, 0, moved);
    save(ownerKey(owner), records);
  });

/** Name a window, or clear the name back to the default. The name belongs to the window (the
 * registry's record), not to the shell backing it; a blank name is "use the default again". The
 * writer caps as the reader does, so a caller that skips the route cannot store a name the next
 * read would silently shrink. */
export const renameWindowAsync = (owner: TerminalOwner, windowId: string, title: string): Promise<void> =>
  withRegistryLock(async () => {
    const records = await listRecords(owner);
    if (!records.some((record) => record.id === windowId)) {
      throw new Error(`no window ${windowId} in ${describeOwner(owner)}`);
    }
    const trimmed = title.trim().slice(0, WINDOW_TITLE_MAX);
    save(
      ownerKey(owner),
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
  owner: TerminalOwner,
  windowId: string,
  direction: "right" | "down",
  pane?: EnvironmentPaneProvider,
): Promise<string> =>
  withRegistryLock(async () => {
    void direction;
    const records = await listRecords(owner);
    const record = records.find((entry) => entry.id === windowId);
    if (record === undefined || record.activePane === "") return "";
    const sessions = await listSessions();
    const active = sessions.find((session) => session.id === record.activePane);
    // A split opens where the shell is now, as the manual says: the announced cwd when it has one,
    // the directory the pane was opened in otherwise. The change env is seeded from the change's
    // own directory either way.
    const changeRoot = await dirOf(owner);
    const cwd = active?.workingDirectory ?? active?.cwd ?? changeRoot;
    const paneId = freshId();
    const resolved = pane === undefined ? {} : await pane();
    // The pane's metadata names the window, so a rebuild adopts it the moment its session exists:
    // a crash between opening it and the focus save cannot orphan it.
    await openPane(
      owner,
      windowId,
      paneId,
      cwd,
      [shell()],
      { cols: 100, rows: 30 },
      {
        // Beside the pane it splits: the same pool and backend, and the same kind of container.
        placement: {
          worker: record.worker,
          ...(record.pool !== undefined ? { pool: record.pool } : {}),
          backend: record.backend,
          ...(record.container !== undefined ? { container: record.container } : {}),
        },
        envDir: changeRoot,
        ...(resolved.env === undefined ? {} : { env: resolved.env }),
        ...(resolved.harness === undefined ? {} : { harness: resolved.harness }),
      },
    );
    try {
      const after = await listRecords(owner);
      save(
        ownerKey(owner),
        after.map((entry) => {
          if (entry.id !== windowId) return { ...entry, active: false };
          const panes = entry.panes.includes(paneId) ? entry.panes : [...entry.panes, paneId];
          return { ...entry, panes, activePane: paneId, active: true, activity: false };
        }),
      );
    } catch (error) {
      // The session is live but could not be recorded; close it rather than leave a pane nothing
      // will show. A crash cannot be caught, but the adopt rule recovers the pane on the next read.
      await closeSession(paneId, record.worker);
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
  owner: TerminalOwner,
  windowId: string,
  paneSessionId: string,
): Promise<void> => {
  const before = registryRecords(ownerKey(owner)).find((entry) => entry.id === windowId);
  await closeSession(paneSessionId, before?.worker);
  const records = await listRecords(owner);
  const record = records.find((entry) => entry.id === windowId);
  if (record === undefined) return;
  const panes = record.panes.filter((pane) => pane !== paneSessionId);
  if (panes.length === 0) {
    // The window goes: its neighbour takes over when it was the active one.
    save(
      ownerKey(owner),
      withSuccessorActive(
        records,
        records.filter((entry) => entry.id !== windowId),
      ),
    );
    return;
  }
  const activePane = record.activePane === paneSessionId ? panes[0]! : record.activePane;
  save(
    ownerKey(owner),
    records.map((entry) => (entry.id === windowId ? { ...entry, panes, activePane } : entry)),
  );
};

/** Close one pane; the window survives if it has another. */
export const closePaneAsync = (
  owner: TerminalOwner,
  windowId: string,
  paneSessionId: string,
): Promise<void> => withRegistryLock(() => closePaneUnlocked(owner, windowId, paneSessionId));

/** Close a window with every pane in it. One that is already gone (its shell exited first) is what
 * was asked for, not a failure. */
export const closeWindowAsync = (owner: TerminalOwner, windowId: string): Promise<void> =>
  withRegistryLock(async () => {
    const record = (await listRecords(owner)).find((entry) => entry.id === windowId);
    for (const pane of record?.panes ?? []) await closePaneUnlocked(owner, windowId, pane);
  });

/** Focus one pane of a window, and bring its window to the front. */
export const focusPaneAsync = (
  owner: TerminalOwner,
  windowId: string,
  paneSessionId: string,
): Promise<void> =>
  withRegistryLock(async () => {
    const records = await listRecords(owner);
    const record = records.find((entry) => entry.id === windowId);
    if (record === undefined || !record.panes.includes(paneSessionId)) return;
    save(
      ownerKey(owner),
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
export const activeHostPane = (
  owner: TerminalOwner,
  sessionId?: string,
): Promise<{ readonly id: string; readonly worker: WorkerId }> =>
  withRegistryLock(async () => {
    const records = await listRecords(owner);
    if (sessionId !== undefined) {
      const holder = records.find((record) => record.panes.includes(sessionId));
      if (holder !== undefined) return { id: sessionId, worker: holder.worker };
      throw new Error(`no live pane ${sessionId} in ${describeOwner(owner)}`);
    }
    const active = records.find((record) => record.active) ?? records[0];
    if (active !== undefined && active.activePane !== "")
      return { id: active.activePane, worker: active.worker };
    throw new NoTerminalWindowError(`no terminal window in ${describeOwner(owner)}`);
  });

/** The change's active pane, opening a shell window when the change has none. Finding and opening
 * are one registry step, so two callers arriving together cannot each open one: the second sees
 * the first's window and takes it. This is the one entry point that opens a window nobody asked
 * for, and it is for background work that needs somewhere to deliver — never for attaching. */
export const ensureActiveHostWindowAsync = (
  owner: TerminalOwner,
  dir: string,
  size: { readonly cols: number; readonly rows: number },
  pane?: EnvironmentPaneProvider,
): Promise<string> =>
  withRegistryLock(async () => {
    const records = await listRecords(owner);
    const active = records.find((record) => record.active) ?? records[0];
    if (active !== undefined && active.activePane !== "") return active.activePane;
    const resolved = pane === undefined ? {} : await pane();
    return openHostWindow(
      owner,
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
  const client = await clientOfSession(sessionId);
  return client === undefined ? false : client.write(sessionId, data);
};

/** Kill every host session of a change and forget its registry entry — a completed or cancelled
 * change has no terminals. */
export const stopHostTerminals = (owner: TerminalOwner): Promise<void> =>
  withRegistryLock(async () => {
    for (const session of await listSessions()) {
      if (sessionOwnerKey(session) === ownerKey(owner)) await closeSession(session.id);
    }
    removeRecords(ownerKey(owner));
  });

// --- Effect wrappers for the routes --------------------------------------------------------------

export const listWindows = (owner: TerminalOwner): Effect.Effect<PresentedWindow[], CommandFailure> =>
  Effect.tryPromise({ try: () => listWindowsAsync(owner), catch: asFailure });

/** Where the change's `onCreate` scripts are: the latest run of each. */
export const setupRuns = (owner: TerminalOwner): Effect.Effect<readonly SetupRun[], CommandFailure> =>
  Effect.tryPromise({ try: () => setupRunsAsync(owner), catch: asFailure });

/** The runs that ended well and closed their window, for the watcher to announce. */
export const endedRuns = (): Effect.Effect<EndedRun[], CommandFailure> =>
  Effect.tryPromise({ try: () => endedRunsAsync(), catch: asFailure });

export const allWindows = (): Effect.Effect<Record<string, PresentedWindow[]>, CommandFailure> =>
  Effect.tryPromise({ try: () => allWindowsAsync(), catch: asFailure });

export const newWindow = (
  owner: TerminalOwner,
  dir: string,
  pane?: EnvironmentPaneProvider,
  changeRoot?: string,
  runner?: RunnerTargetDto,
): Effect.Effect<string, CommandFailure> =>
  Effect.tryPromise({
    try: async () => (await newWindowAsync(owner, dir, undefined, pane, changeRoot, runner)).activePane,
    catch: asFailure,
  });

export const newWindowHere = (
  owner: TerminalOwner,
  dir: string,
  pane?: EnvironmentPaneProvider,
  runner?: RunnerTargetDto,
): Effect.Effect<string, CommandFailure> =>
  Effect.tryPromise({
    try: async () => (await newWindowHereAsync(owner, dir, undefined, pane, runner)).activePane,
    catch: asFailure,
  });

export const ensureActiveHostWindow = (
  owner: TerminalOwner,
  dir: string,
  size: { readonly cols: number; readonly rows: number },
  pane?: EnvironmentPaneProvider,
): Effect.Effect<string, CommandFailure> =>
  Effect.tryPromise({ try: () => ensureActiveHostWindowAsync(owner, dir, size, pane), catch: asFailure });

export const selectWindowById = (
  owner: TerminalOwner,
  windowId: string,
): Effect.Effect<void, CommandFailure> =>
  Effect.tryPromise({ try: () => selectWindowByIdAsync(owner, windowId), catch: asFailure });

export const moveWindow = (
  owner: TerminalOwner,
  from: number,
  to: number,
): Effect.Effect<void, CommandFailure> =>
  Effect.tryPromise({ try: () => moveWindowAsync(owner, from, to), catch: asFailure });

export const renameWindow = (
  owner: TerminalOwner,
  windowId: string,
  title: string,
): Effect.Effect<void, CommandFailure> =>
  Effect.tryPromise({ try: () => renameWindowAsync(owner, windowId, title), catch: asFailure });

export const splitPane = (
  owner: TerminalOwner,
  windowId: string,
  direction: "right" | "down",
  pane?: EnvironmentPaneProvider,
): Effect.Effect<string, CommandFailure> =>
  Effect.tryPromise({
    try: () => splitPaneAsync(owner, windowId, direction, pane),
    catch: asFailure,
  });

export const closeWindow = (owner: TerminalOwner, windowId: string): Effect.Effect<void, CommandFailure> =>
  Effect.tryPromise({ try: () => closeWindowAsync(owner, windowId), catch: asFailure });

export const closePane = (
  owner: TerminalOwner,
  windowId: string,
  paneSessionId: string,
): Effect.Effect<void, CommandFailure> =>
  Effect.tryPromise({ try: () => closePaneAsync(owner, windowId, paneSessionId), catch: asFailure });

export const focusPane = (
  owner: TerminalOwner,
  windowId: string,
  paneSessionId: string,
): Effect.Effect<void, CommandFailure> =>
  Effect.tryPromise({ try: () => focusPaneAsync(owner, windowId, paneSessionId), catch: asFailure });
