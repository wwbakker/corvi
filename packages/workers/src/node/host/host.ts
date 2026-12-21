/**
 * The terminal host: a process that owns ptys and outlives its clients.
 *
 * It listens on a unix socket and speaks the newline-delimited JSON protocol in `protocol.ts`.
 * Each connection first `hello`s with the token from `<socket>.token` (mode 0600). The host
 * writes three records beside the socket — token, pid, owner.json — all 0600, **after** it is
 * listening, so a client never reads a token for a host that failed to bind.
 *
 * What the host owns across a client's life (the "terminals survive a restart" property):
 *   - the pty and its shell, whether or not a client is attached;
 *   - the session record, keyed by id, with cwd / createdAt / pty pid / alive / lastSeq, the
 *     reporter's OSC status and the terminal's own title, discoverable with `session.list`;
 *   - a bounded (4 MiB by default) byte replay buffer with offsets, so `attach since` can resume.
 *     The reply carries `oldestSeq` and `truncated` (a `since` before the buffer start). The bound
 *     is per live session and configurable with `CORVI_HOST_REPLAY_BYTES` (read once at host
 *     startup), which the tests use to force a gap;
 *   - **flow control**: a client that reads slower than a program prints has at most about
 *     `MAX_QUEUED_BYTES` queued on its socket; past that the printing pty is paused until the
 *     socket drains, closes or detaches, so the program waits in its write. With no client
 *     attached nothing is queued and nothing waits;
 *   - the **exit** of a session: a dead session is retained (exitCode, signal, exitedAt) rather
 *     than deleted, and `attach` replays its buffer then sends the final `exit`; `kill` signals
 *     the pty and the record is retained like any other exit. At most 64 dead sessions are kept,
 *     evicting the oldest exit first;
 *   - **incarnation**: every `open` of an id gets a fresh, monotonically increasing incarnation.
 *     Data and exit events carry it, so a client can tell a reused id from the session it
 *     replaced; reopening a retained dead id retires the old pty so its late callbacks cannot
 *     emit for the reused id;
 *   - **identity**: every pty is seeded with `CORVI_SESSION_ID` and `CORVI_SESSION_INCARNATION`,
 *     so a reporter inside it can name its own session; a caller's `env` cannot override them;
 *   - **OSC status**: a reporter may emit `ESC ] 1337 ; corvi = <base64 json> BEL`; the host
 *     parses it out of the pty stream (see `osc.ts`), strips it before forwarding, records it on
 *     the session, and clears it on exit;
 *   - **the terminal's title**: a shell prompt or a program names the terminal with `OSC 0`/`1`/
 *     `2`. The host reads the newest one without removing it from the stream (a terminal shows
 *     its title too) and records it on the session, so the server can name the window the way
 *     the thing inside it names itself;
 *   - **the directory the shell is in**: `OSC 7` (`file://host/path`), which a prompt announces
 *     as you `cd`. It is the one fact a command cannot take over, so a window can keep saying
 *     where it is while it also says what runs there;
 *   - **what is in the foreground**: the pty's foreground process group, sampled from `ps` and
 *     cached for a second, so a window can say what is running in it (`gradle`, `nvim`, `pi`)
 *     rather than only the shell it was opened with;
 *   - **containers**: a session opened on the `container` backend runs in a container of its own
 *     (`container.ts`), under the same pty. The container goes with its session, and a starting
 *     host removes the ones an earlier host on its socket left: it does not reattach to them;
 *   - **idle shutdown**: with `idleMs > 0`, once there are no client connections and no live
 *     sessions for that long, the host closes. A live session always keeps it up, and an accepted
 *     connection cancels a pending shutdown.
 *
 * The client (the server) owns what is not here: which change/window a session belongs to,
 * labels, the agent-status registry, and re-association after a restart.
 */
import { randomBytes } from "node:crypto";
import { chmodSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { connect as connectTo, createServer, type Server, type Socket } from "node:net";
import { spawn, type IPty } from "node-pty";
import {
  parseRequest,
  requestIdFrom,
  requestTypeOf,
  PROTOCOL,
  BACKEND_UNAVAILABLE,
  NO_SUCH_SESSION,
  type HostRequest,
  type Owner,
  type SessionContainer,
  type SessionEnvironment,
  type SessionInfo,
  type SessionStatus,
  type WorkerFacts,
} from "../../protocol.ts";
import { parseOsc, scanTerminal } from "../osc.ts";
import { makeJobSampler, type JobSample } from "./jobs.ts";
import { envNumber } from "../env.ts";
import {
  containerLaunch,
  containerName,
  detectRuntime,
  listEnvironmentImages,
  readForeground,
  hasImage,
  removeEnvironmentImages,
  removeContainer,
  removeWorkerContainers,
  workerLabelOf,
  type Runtime,
} from "./container.ts";

const DEFAULT_MAX_BUFFER_BYTES = 4 * 1024 * 1024;

/** The replay bound, read once when the host process starts. A non-numeric, non-positive or
 * non-finite override falls back to the default rather than disabling the bound. */
const replayBufferBytes = (): number =>
  Math.floor(envNumber("CORVI_HOST_REPLAY_BYTES", DEFAULT_MAX_BUFFER_BYTES));

const MAX_BUFFER_BYTES = replayBufferBytes();
const MAX_DEAD_SESSIONS = 64;
/** What may wait on one client's socket before the pty that is printing is paused. */
const MAX_QUEUED_BYTES = 1024 * 1024;

export type HostOptions = {
  /** Where the unix socket lives. The token/pid/owner records are written beside it. */
  readonly socketPath: string;
  /** The checkout this host was started from, recorded so a client can detect a stale host. */
  readonly checkout?: string;
  /** The build identity, recorded for the same reason. */
  readonly buildId?: string;
  /** Close after this many ms with no client and no live session; 0 disables. */
  readonly idleMs?: number;
  /** Called once after a close finishes. `main.ts` uses it to end the process, which the signal
   * listeners would otherwise keep alive. */
  readonly onClosed?: () => void;
};

export type HostHandle = {
  readonly owner: Owner;
  /** Kill every pty, unlink the records, close the socket. Idempotent. */
  readonly close: () => Promise<void>;
};

type Connection = {
  readonly socket: Socket;
  authed: boolean;
  readonly subscriptions: Set<string>;
};

/** One chunk of output as it sat in the stream: `offset` is the byte offset of its first byte. */
type Buffered = { readonly offset: number; readonly data: Buffer };

type Session = {
  readonly id: string;
  readonly incarnation: number;
  readonly pty: IPty;
  readonly cwd: string;
  readonly createdAt: string;
  readonly buffer: Buffered[];
  bufferBytes: number;
  /** Total bytes emitted for this session: the next chunk's offset. */
  emitted: number;
  readonly subscribers: Set<Connection>;
  /** The subscribers whose sockets are full; the pty is paused while there are any. */
  readonly waitingFor: Set<Connection>;
  alive: boolean;
  exitCode?: number;
  signal?: number;
  exitedAt?: string;
  /** The parsed OSC status the reporter last sent, if any. */
  status?: SessionStatus;
  /** The newest title the terminal in this pty was given (`OSC 0`/`1`/`2`): the directory a
   * prompt is in, or the name of the program running in it. Absent until something sets one. */
  title?: string;
  /** The directory the shell last announced (`OSC 7`), which moves as it `cd`s. Absent until a
   * prompt announces one; `cwd` remains where the session was opened. */
  workingDirectory?: string;
  /** The container a `container` session runs in, and what was last read from inside it. */
  readonly container?: SessionContainerState;
  /** Bytes held because they might be the start of a split OSC sequence. */
  oscCarry: Buffer;
  /** Bytes held because a title sequence might have been split across chunks. Only the scanner
   * reads them; they were already forwarded to the display. */
  titleCarry: Buffer;
  /** The server's opaque metadata (at least a change id), returned by `session.list` so it can
   * rebuild its registry after a restart. */
  readonly metadata?: Record<string, string>;
  /** Set when this session object is superseded (killed-and-reopened); its late pty callbacks
   * must not emit for the reused id. */
  retired: boolean;
};

/** node-pty yields a Buffer once spawned with `encoding: null`; the typings still say string. */
const asBuffer = (data: string): Buffer => (Buffer.isBuffer(data) ? data : Buffer.from(data, "utf8"));

const baseEnv = (): Record<string, string> => {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) if (value !== undefined) env[key] = value;
  return env;
};

/** The environment a session's program starts with. Stated whole, it is exactly that: the opener
 * scrubbed its launcher's variables, and merging this process's own back in would reinstate the
 * keys the scrub removed. Inherited, it is this process's with the opener's changes over it. None
 * stated is this process's own. */
export const sessionEnvironment = (
  environment: SessionEnvironment | undefined,
  own: Readonly<Record<string, string>>,
): Record<string, string> => {
  if (environment === undefined) return { ...own };
  if (!environment.inherit) return { ...environment.set };
  const env = { ...own };
  for (const name of environment.unset ?? []) delete env[name];
  return { ...env, ...environment.set };
};

/** A backend this worker does not have, which the opener is told by its code. */
class BackendUnavailable extends Error {}

type SessionContainerState = {
  readonly name: string;
  readonly runtime: Runtime;
  /** The listener that forwards the session's Corvi API calls, and its socket's path. */
  readonly api?: { readonly server: Server; readonly socket: string };
  job?: string;
  jobAt: number;
  jobReading: boolean;
};

/** What this worker is, for a placement: the machine it runs on, and the backends it has. A
 * container runtime that answers adds `container`. */
const workerFacts = (runtime: Runtime | undefined): WorkerFacts => ({
  labels: { os: process.platform, arch: process.arch },
  backends: runtime === undefined ? ["host"] : ["host", "container"],
  ...(runtime === undefined ? {} : { runtime: runtime.program }),
});

/** How long "no runtime answers" stands before it is asked again: a daemon may be started later. */
const RUNTIME_RECHECK_MS = 30_000;
/** How long `host.info` waits for a runtime to answer before it describes the worker without one. */
const INFO_RUNTIME_WAIT_MS = 2_000;
/** How long a container's foreground program, read from inside it, serves. */
const CONTAINER_JOB_MS = 1000;

/** Forward every connection on a unix socket to `target` (`host:port`): how a session in a
 * container, which cannot reach the worker's loopback, reaches Corvi's API. Bytes only: the
 * requests are the session's own. */
const forwardApi = (socket: string, targetNow: () => string): Server => {
  try {
    unlinkSync(socket);
  } catch {
    // none left from before
  }
  const server = createServer((client) => {
    // Asked at each connection: the API moves when its server restarts.
    const target = targetNow();
    const at = target.lastIndexOf(":");
    const host = at === -1 ? "127.0.0.1" : target.slice(0, at);
    const port = Number(at === -1 ? target : target.slice(at + 1));
    const upstream = connectTo({ host, port });
    client.pipe(upstream);
    upstream.pipe(client);
    const end = (): void => {
      client.destroy();
      upstream.destroy();
    };
    client.on("error", end);
    upstream.on("error", end);
    client.on("close", end);
    upstream.on("close", end);
  });
  server.on("error", (error) => console.error(`terminal host: api socket ${socket}: ${error.message}`));
  // The worker's user alone, as its own socket is: the directory it is in is that user's too.
  server.listen(socket, () => {
    try {
      chmodSync(socket, 0o600);
    } catch {
      // closed already
    }
  });
  return server;
};

export const startHost = async (options: HostOptions): Promise<HostHandle> => {
  const socketPath = options.socketPath;
  const checkout = options.checkout ?? process.cwd();
  const buildId = options.buildId ?? "unversioned";
  const idleMs = Math.max(0, options.idleMs ?? 0);

  const token = randomBytes(24).toString("hex");
  const owner: Owner = {
    pid: process.pid,
    socket: socketPath,
    checkout,
    buildId,
    protocol: PROTOCOL,
    startedAt: new Date().toISOString(),
    node: process.versions.node,
    electron: process.versions.electron,
    bun: process.versions.bun,
  };

  const workerLabel = workerLabelOf(socketPath);
  let runtime: Runtime | undefined;
  /** The images removed on request and not seen since: a build of one uses none of the runtime's
   * cache, which may still hold the step that made somebody remove it. A build that fails leaves it
   * here for the next. */
  const removedImages = new Set<string>();
  const isRemoved = async (runtime: Runtime, tag: string): Promise<boolean> => {
    if (!removedImages.has(tag)) return false;
    if (!(await hasImage(runtime, tag))) return true;
    removedImages.delete(tag);
    return false;
  };
  let runtimeAskedAt = 0;
  let runtimeAsking: Promise<Runtime | undefined> | undefined;
  let cleared: Promise<void> | undefined;
  /** The container runtime, asked for once it is needed. Found, it stays; missing, it is asked for
   * again after a while. The first time one is found, an earlier host's containers are removed,
   * which nothing but a container session waits for (`cleared`). */
  const findRuntime = (): Promise<Runtime | undefined> => {
    if (runtime !== undefined) return Promise.resolve(runtime);
    if (runtimeAskedAt !== 0 && Date.now() - runtimeAskedAt < RUNTIME_RECHECK_MS)
      return Promise.resolve(undefined);
    runtimeAsking ??= detectRuntime(process.env)
      .then(async (found) => {
        runtimeAskedAt = Date.now();
        if (found !== undefined && runtime === undefined) {
          runtime = found;
          cleared = removeWorkerContainers(found, workerLabel).catch(() => undefined);
        }
        return runtime;
      })
      .catch(() => undefined)
      .finally(() => {
        runtimeAsking = undefined;
      });
    return runtimeAsking;
  };

  /** Where Corvi's API is, as a server last said (`host.api`). Until one says, a session's socket
   * leads where the session was opened with. */
  let apiTarget: string | undefined;

  /** What goes with a container session when it ends: the container, and its API socket. */
  const releaseContainer = (state: SessionContainerState | undefined): Promise<void> => {
    if (state === undefined) return Promise.resolve();
    if (state.api !== undefined) {
      state.api.server.close();
      try {
        unlinkSync(state.api.socket);
      } catch {
        // already gone
      }
    }
    return removeContainer(state.runtime, state.name);
  };

  const sessions = new Map<string, Session>();
  // One number per id this host has opened, so a reopened id gets a fresh incarnation. A host
  // lives for one app session and ids are bounded by open windows, so this does not need
  // eviction; it would only matter if a host were long-lived across many distinct ids.
  const incarnations = new Map<string, number>();
  const connections = new Set<Connection>();
  let lastActive = Date.now();
  let idleTimer: ReturnType<typeof setTimeout> | undefined;

  /** Record activity and cancel any idle shutdown already in flight. */
  const touch = (): void => {
    lastActive = Date.now();
    if (idleTimer !== undefined) {
      clearTimeout(idleTimer);
      idleTimer = undefined;
    }
  };

  const send = (socket: Socket, message: unknown): void => {
    if (socket.destroyed) return;
    socket.write(`${JSON.stringify(message)}\n`);
  };

  const respond = (
    connection: Connection,
    request: HostRequest,
    extra: Record<string, unknown> = {},
  ): void => {
    send(connection.socket, { type: "ok", request: request.type, requestId: request.requestId, ...extra });
  };

  const fail = (
    connection: Connection,
    request: HostRequest | undefined,
    type: string,
    message: string,
    code?: string,
  ): void => {
    send(connection.socket, {
      type: "error",
      request: type,
      requestId: request?.requestId,
      message,
      ...(code !== undefined ? { code } : {}),
    });
  };

  const trimBuffer = (session: Session): void => {
    while (session.bufferBytes > MAX_BUFFER_BYTES && session.buffer.length > 1) {
      session.bufferBytes -= session.buffer.shift()!.data.length;
    }
  };

  /** Evict retained dead sessions oldest-exit-first. */
  const evictDead = (): void => {
    const dead = [...sessions.values()]
      .filter((session) => !session.alive)
      .sort((a, b) => (a.exitedAt ?? "").localeCompare(b.exitedAt ?? ""));
    while (dead.length > MAX_DEAD_SESSIONS) sessions.delete(dead.shift()!.id);
  };

  /** Stop reading the pty until this subscriber's socket has drained. */
  const waitFor = (session: Session, connection: Connection): void => {
    session.waitingFor.add(connection);
    session.pty.pause();
  };

  /** A subscriber caught up or left: read the pty again unless another one is still behind. */
  const stopWaitingFor = (session: Session, connection: Connection): void => {
    if (session.waitingFor.delete(connection) && session.waitingFor.size === 0) session.pty.resume();
  };

  /** Append bytes to a session's replay buffer and stream them to its subscribers. */
  const emitChunk = (session: Session, chunk: Buffer): void => {
    if (chunk.length === 0) return;
    const entry: Buffered = { offset: session.emitted, data: chunk };
    session.emitted += chunk.length;
    session.buffer.push(entry);
    session.bufferBytes += chunk.length;
    trimBuffer(session);
    for (const connection of session.subscribers) {
      send(connection.socket, {
        type: "data",
        id: session.id,
        incarnation: session.incarnation,
        seq: entry.offset,
        data: chunk.toString("base64"),
      });
      if (connection.socket.writableLength > MAX_QUEUED_BYTES) waitFor(session, connection);
    }
  };

  type OpenInput = {
    readonly id: string;
    readonly cwd: string;
    readonly command: readonly string[];
    readonly cols: number;
    readonly rows: number;
    readonly environment: SessionEnvironment | undefined;
    readonly metadata: Record<string, string> | undefined;
  };

  /** The live session an id already has, which an open answers with instead of a second one. */
  const liveSession = (id: string): { opened: false; incarnation: number } | undefined => {
    const existing = sessions.get(id);
    return existing?.alive ? { opened: false, incarnation: existing.incarnation } : undefined;
  };

  /** The next incarnation of an id. Replacing a retained dead id retires the old session, so its
   * late callbacks cannot emit. */
  const nextIncarnation = (id: string): number => {
    const existing = sessions.get(id);
    if (existing) {
      existing.retired = true;
      existing.subscribers.clear();
      existing.waitingFor.clear();
    }
    const incarnation = (incarnations.get(id) ?? 0) + 1;
    incarnations.set(id, incarnation);
    return incarnation;
  };

  /** The variables every session's program is given whatever its opener says. */
  const sessionIdentity = (id: string, incarnation: number): Record<string, string> => ({
    CORVI_SESSION_ID: id,
    CORVI_SESSION_INCARNATION: String(incarnation),
  });
  const identity = (id: string, incarnation: number): Record<string, string> => ({
    TERM: "xterm-256color",
    ...sessionIdentity(id, incarnation),
  });

  const openSession = (input: OpenInput): { opened: boolean; incarnation: number } => {
    const live = liveSession(input.id);
    if (live !== undefined) return live;
    const incarnation = nextIncarnation(input.id);
    const [file, ...args] = input.command;
    return startSession(input, incarnation, {
      file: file ?? "/bin/sh",
      args,
      // What a program needs to know about the pane (the image protocol it draws) is in the
      // environment the server sends: each harness's pane variables.
      env: { ...sessionEnvironment(input.environment, baseEnv()), ...identity(input.id, incarnation) },
    });
  };

  /** Open a session in a container of its own. The image's environment is the base, so only what
   * the opener set reaches the program, whether or not it asked to inherit: the worker's own
   * environment is the host's, and means nothing inside. */
  const openContainerSession = async (
    input: OpenInput,
    container: SessionContainer | undefined,
  ): Promise<{ opened: boolean; incarnation: number }> => {
    const found = await findRuntime();
    if (found === undefined) throw new BackendUnavailable("this worker has no container backend");
    await cleared;
    if (container === undefined) throw new Error("a container session names its container");
    // Asked again after the wait: another open of the id may have won it.
    const live = liveSession(input.id);
    if (live !== undefined) return live;
    const incarnation = nextIncarnation(input.id);
    const name = containerName(workerLabel, input.id, incarnation);
    const launch = await containerLaunch({
      runtime: found,
      name,
      workerLabel,
      sessionId: input.id,
      cwd: input.cwd,
      command: input.command,
      user: { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 },
      container,
      buildAfresh: (tag) => isRemoved(found, tag),
      // The opener's terminal type stands: what the image knows is its to say.
      variables: {
        ...identity(input.id, incarnation),
        ...(input.environment?.set ?? {}),
        ...sessionIdentity(input.id, incarnation),
      },
      ownEnvironment: baseEnv(),
    });
    const opened = container.api?.target ?? "";
    const api =
      container.api === undefined
        ? undefined
        : {
            server: forwardApi(container.api.socket, () => apiTarget ?? opened),
            socket: container.api.socket,
          };
    try {
      return startSession(input, incarnation, launch, {
        name,
        runtime: found,
        ...(api !== undefined ? { api } : {}),
        jobAt: 0,
        jobReading: false,
      });
    } catch (error) {
      // A session that did not start leaves no socket for a later one to find.
      if (api !== undefined) {
        api.server.close();
        rmSync(api.socket, { force: true });
      }
      throw error;
    }
  };

  const startSession = (
    input: OpenInput,
    incarnation: number,
    launch: { readonly file: string; readonly args: readonly string[]; readonly env: Record<string, string> },
    container?: SessionContainerState,
  ): { opened: boolean; incarnation: number } => {
    const { id, cwd, metadata } = input;
    const child = spawn(launch.file, [...launch.args], {
      name: "xterm-256color",
      cwd,
      cols: input.cols,
      rows: input.rows,
      // Raw bytes, not decoded strings: the pty owns the byte stream and so should we.
      encoding: null,
      env: launch.env,
    });
    const session: Session = {
      id,
      incarnation,
      pty: child,
      cwd,
      createdAt: new Date().toISOString(),
      buffer: [],
      bufferBytes: 0,
      emitted: 0,
      subscribers: new Set(),
      waitingFor: new Set(),
      alive: true,
      ...(container !== undefined ? { container } : {}),
      oscCarry: Buffer.alloc(0),
      titleCarry: Buffer.alloc(0),
      ...(metadata !== undefined ? { metadata } : {}),
      retired: false,
    };
    sessions.set(id, session);
    touch();
    child.onData((data) => {
      if (session.retired || sessions.get(id) !== session) return;
      const chunk = asBuffer(data);
      const parsed = parseOsc(chunk, session.oscCarry);
      session.oscCarry = parsed.carry;
      const scanned = scanTerminal(chunk, session.titleCarry);
      session.titleCarry = scanned.carry;
      if (scanned.title !== undefined) session.title = scanned.title;
      if (scanned.directory !== undefined) session.workingDirectory = scanned.directory;
      for (const status of parsed.statuses) {
        session.status =
          status.status === "clear"
            ? undefined
            : {
                state: status.status,
                ...(status.reason ? { reason: status.reason } : {}),
                ...(status.name ? { name: status.name } : {}),
                ...(status.message ? { message: status.message } : {}),
                ...(status.sessionName ? { sessionName: status.sessionName } : {}),
                at: new Date().toISOString(),
              };
      }
      emitChunk(session, parsed.clean);
    });
    child.onExit(({ exitCode, signal }) => {
      if (session.retired || sessions.get(id) !== session) return;
      // Flush a held partial introducer: session end must not swallow real bytes.
      const carry = session.oscCarry;
      session.oscCarry = Buffer.alloc(0);
      emitChunk(session, carry);
      const sig = typeof signal === "number" && signal > 0 ? signal : 0;
      // Retain the record: a later attach must get a defined final state, not a hang.
      session.alive = false;
      session.exitCode = exitCode;
      session.signal = sig;
      session.exitedAt = new Date().toISOString();
      session.status = undefined;
      // The client is gone; the container may not be (a client that was killed leaves it running).
      void releaseContainer(session.container);
      touch();
      for (const connection of session.subscribers) {
        send(connection.socket, {
          type: "exit",
          id,
          incarnation: session.incarnation,
          exitCode,
          signal: sig,
        });
      }
      evictDead();
    });
    return { opened: true, incarnation };
  };

  type AttachReply = {
    alive: boolean;
    incarnation: number;
    oldestSeq: number;
    truncated: boolean;
    exitCode?: number;
    signal?: number;
  };

  /** Replay from `since` and report the session's state, including whether the buffer had already
   * dropped bytes before `since`. A negative `since` is clamped to the start. */
  const attach = (connection: Connection, id: string, since: number): AttachReply => {
    const session = sessions.get(id);
    if (session === undefined) return { alive: false, incarnation: 0, oldestSeq: 0, truncated: false };
    const from = Math.max(0, since);
    connection.subscriptions.add(id);
    session.subscribers.add(connection);
    const oldestSeq = session.buffer[0]?.offset ?? session.emitted;
    const truncated = from < oldestSeq;
    for (const entry of session.buffer) {
      const end = entry.offset + entry.data.length;
      if (end <= from) continue;
      const skip = Math.max(0, from - entry.offset);
      const data = skip === 0 ? entry.data : entry.data.subarray(skip);
      send(connection.socket, {
        type: "data",
        id,
        incarnation: session.incarnation,
        seq: entry.offset + skip,
        data: data.toString("base64"),
      });
    }
    return {
      alive: session.alive,
      incarnation: session.incarnation,
      oldestSeq,
      truncated,
      ...(session.exitCode !== undefined ? { exitCode: session.exitCode } : {}),
      ...(session.signal !== undefined ? { signal: session.signal } : {}),
    };
  };

  const detach = (connection: Connection, id: string): void => {
    connection.subscriptions.delete(id);
    const session = sessions.get(id);
    if (session === undefined) return;
    session.subscribers.delete(connection);
    stopWaitingFor(session, connection);
  };

  /** The last `ps` sample, and the one read in flight, shared by every session read. */
  const sampleJobs = makeJobSampler();

  /** A container's foreground program is read inside it, which `ps` here cannot see: the last
   * answer serves, and a stale one starts the next read without anything waiting for it. */
  const containerJob = (state: SessionContainerState): string | undefined => {
    if (!state.jobReading && Date.now() - state.jobAt >= CONTAINER_JOB_MS) {
      state.jobReading = true;
      void readForeground(state.runtime, state.name)
        .then((job) => {
          state.job = job;
        })
        .finally(() => {
          state.jobAt = Date.now();
          state.jobReading = false;
        });
    }
    return state.job;
  };

  /** What one session's terminal is running in the foreground. A dead session has no job: its pid
   * may already belong to someone else. */
  const jobOf = (session: Session, sample: JobSample | undefined): string | undefined => {
    if (!session.alive) return undefined;
    if (session.container !== undefined) return containerJob(session.container);
    if (sample === undefined) return undefined;
    const group = sample.foregroundOf.get(session.pty.pid);
    return group === undefined ? undefined : sample.nameOfGroup.get(group);
  };

  const listSessions = async (): Promise<SessionInfo[]> => {
    const sample = await sampleJobs();
    return [...sessions.values()].map((session) => {
      const job = jobOf(session, sample);
      return {
        id: session.id,
        incarnation: session.incarnation,
        cwd: session.cwd,
        pid: session.pty.pid,
        createdAt: session.createdAt,
        alive: session.alive,
        lastSeq: session.emitted,
        ...(session.exitCode !== undefined ? { exitCode: session.exitCode } : {}),
        ...(session.signal !== undefined ? { signal: session.signal } : {}),
        ...(session.exitedAt !== undefined ? { exitedAt: session.exitedAt } : {}),
        ...(session.status !== undefined ? { status: session.status } : {}),
        ...(session.title !== undefined ? { title: session.title } : {}),
        ...(session.workingDirectory !== undefined ? { workingDirectory: session.workingDirectory } : {}),
        ...(job !== undefined ? { job } : {}),
        ...(session.metadata !== undefined ? { metadata: session.metadata } : {}),
      };
    });
  };

  const handle = (connection: Connection, value: unknown): void => {
    const request = parseRequest(value);
    if (request === undefined) {
      const type = requestTypeOf(value);
      const requestId = requestIdFrom(value);
      send(connection.socket, {
        type: "error",
        request: type,
        ...(requestId !== undefined ? { requestId } : {}),
        message: `unknown or malformed request: ${type}`,
      });
      return;
    }
    if (request.type !== "hello" && !connection.authed) {
      fail(connection, request, request.type, "hello first");
      return;
    }
    touch();
    switch (request.type) {
      case "hello": {
        if (request.token !== token) {
          fail(connection, request, request.type, "bad token");
          connection.socket.end();
          return;
        }
        connection.authed = true;
        send(connection.socket, { type: "welcome", requestId: request.requestId, owner });
        return;
      }
      case "host.api":
        apiTarget = request.target;
        respond(connection, request, {});
        return;
      case "host.info":
        // Bounded well under a client's patience: a runtime whose daemon is slow to answer is
        // reported once it has, and never keeps a server from its host sessions.
        void Promise.race([
          findRuntime(),
          new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), INFO_RUNTIME_WAIT_MS)),
        ]).then((found) => respond(connection, request, { owner, worker: workerFacts(found ?? runtime) }));
        return;
      case "host.shutdown": {
        // Reply, let the write drain, then tear down: the client can read the answer first.
        let finished = false;
        const finish = (): void => {
          if (finished) return;
          finished = true;
          void close();
        };
        connection.socket.write(
          `${JSON.stringify({ type: "ok", request: request.type, requestId: request.requestId })}\n`,
          finish,
        );
        setTimeout(finish, 250);
        return;
      }
      case "session.open": {
        const input: OpenInput = {
          id: request.id,
          cwd: request.cwd ?? checkout,
          command: request.command ?? ["/bin/sh"],
          cols: request.cols ?? 80,
          rows: request.rows ?? 24,
          environment: request.environment,
          metadata: request.metadata,
        };
        if (request.backend !== "container") {
          respond(connection, request, openSession(input));
          return;
        }
        void openContainerSession(input, request.container).then(
          (opened) => respond(connection, request, opened),
          (error: unknown) =>
            fail(
              connection,
              request,
              request.type,
              error instanceof Error ? error.message : String(error),
              error instanceof BackendUnavailable ? BACKEND_UNAVAILABLE : undefined,
            ),
        );
        return;
      }
      case "session.attach": {
        if (!sessions.has(request.id)) {
          fail(connection, request, request.type, `no such session: ${request.id}`, NO_SUCH_SESSION);
          return;
        }
        const result = attach(connection, request.id, request.since ?? 0);
        respond(connection, request, result);
        // A dead session answers with its final state right after the replay.
        if (!result.alive) {
          send(connection.socket, {
            type: "exit",
            id: request.id,
            incarnation: result.incarnation,
            exitCode: result.exitCode ?? 0,
            signal: result.signal ?? 0,
          });
        }
        return;
      }
      case "session.detach":
        if (request.id !== undefined) detach(connection, request.id);
        respond(connection, request);
        return;
      case "session.write": {
        const session = request.id === undefined ? undefined : sessions.get(request.id);
        const applied = session?.alive === true && request.data !== undefined;
        if (applied && request.data !== undefined) session.pty.write(Buffer.from(request.data, "base64"));
        respond(connection, request, { applied });
        return;
      }
      case "session.resize": {
        const session = request.id === undefined ? undefined : sessions.get(request.id);
        const applied = session?.alive === true && request.cols !== undefined && request.rows !== undefined;
        if (applied && session !== undefined && request.cols !== undefined && request.rows !== undefined) {
          try {
            session.pty.resize(request.cols, request.rows);
          } catch {
            // exited between the lookup and the resize
          }
        }
        respond(connection, request, { applied });
        return;
      }
      case "session.kill": {
        const session = request.id === undefined ? undefined : sessions.get(request.id);
        if (session?.alive) {
          // Signal it and let onExit retain the record with its real exit code and signal, so a
          // killed shell is distinguishable from a typed `exit`.
          try {
            session.pty.kill();
          } catch {
            // already gone
          }
          // Killing the runtime's client does not stop what it started.
          void releaseContainer(session.container);
        }
        respond(connection, request);
        return;
      }
      case "session.list":
        // The foreground job is one `ps` for every session, joined by any poll that arrives while
        // it runs; a failure still answers, with the names it last had.
        void listSessions()
          .then((sessions) => respond(connection, request, { sessions }))
          .catch(() => undefined);
        return;
      case "images.list":
        void findRuntime()
          .then((found) => {
            if (found === undefined) throw new Error("neither docker nor podman answers here");
            return listEnvironmentImages(found);
          })
          .then(
            (images) => respond(connection, request, { images }),
            (error: unknown) =>
              fail(connection, request, request.type, error instanceof Error ? error.message : String(error)),
          );
        return;
      case "images.remove":
        void findRuntime()
          .then((found) =>
            found === undefined
              ? { removed: [], failed: request.tags.map((tag) => ({ tag, reason: "no container runtime" })) }
              : removeEnvironmentImages(found, request.tags),
          )
          .then((result) => {
            for (const tag of result.removed) removedImages.add(tag);
            return result;
          })
          .then(
            (result) => respond(connection, request, result),
            (error: unknown) =>
              fail(connection, request, request.type, error instanceof Error ? error.message : String(error)),
          );
        return;
    }
  };

  let server: Server | undefined;
  let closing = false;
  let idleInterval: ReturnType<typeof setInterval> | undefined;

  const close = async (): Promise<void> => {
    if (closing) return;
    closing = true;
    if (idleInterval !== undefined) {
      clearInterval(idleInterval);
      idleInterval = undefined;
    }
    if (idleTimer !== undefined) {
      clearTimeout(idleTimer);
      idleTimer = undefined;
    }
    const containers: Promise<void>[] = [];
    for (const session of sessions.values()) {
      try {
        session.pty.kill();
      } catch {
        // already gone
      }
      if (session.alive) containers.push(releaseContainer(session.container));
    }
    sessions.clear();
    // A container dies with its worker: waited for, because nothing removes it once this is gone
    // but the next host on this socket.
    await Promise.all(containers);
    for (const connection of connections) connection.socket.destroy();
    connections.clear();
    await new Promise<void>((resolve) => (server === undefined ? resolve() : server.close(() => resolve())));
    for (const path of [`${socketPath}.token`, `${socketPath}.pid`, `${socketPath}.owner.json`, socketPath]) {
      try {
        unlinkSync(path);
      } catch {
        // already gone
      }
    }
    options.onClosed?.();
  };

  await new Promise<void>((resolve, reject) => {
    server = createServer((socket) => {
      const connection: Connection = { socket, authed: false, subscriptions: new Set() };
      // An accepted connection is activity: cancel any idle shutdown already in flight.
      touch();
      connections.add(connection);
      socket.setEncoding("utf8");
      let pending = "";
      socket.on("data", (data: string) => {
        pending += data;
        for (;;) {
          const newline = pending.indexOf("\n");
          if (newline === -1) break;
          const line = pending.slice(0, newline);
          pending = pending.slice(newline + 1);
          if (line.trim() === "") continue;
          let value: unknown;
          try {
            value = JSON.parse(line);
          } catch (error) {
            // A line that is not JSON cannot carry a requestId; the client surfaces it as a
            // protocol error rather than a reply to any call.
            send(socket, {
              type: "error",
              request: "parse",
              message: error instanceof Error ? error.message : String(error),
            });
            continue;
          }
          try {
            handle(connection, value);
          } catch (error) {
            // A throw inside handling still answers the caller, with its requestId when it had
            // one.
            const requestId = requestIdFrom(value);
            send(socket, {
              type: "error",
              request: requestTypeOf(value),
              ...(requestId !== undefined ? { requestId } : {}),
              message: error instanceof Error ? error.message : String(error),
            });
          }
        }
      });
      socket.on("close", () => {
        connections.delete(connection);
        for (const id of connection.subscriptions) detach(connection, id);
        touch();
      });
      socket.on("drain", () => {
        for (const id of connection.subscriptions) {
          const session = sessions.get(id);
          if (session !== undefined) stopWaitingFor(session, connection);
        }
      });
      socket.on("error", () => socket.destroy());
    });

    // The socket must be 0600 the moment it exists, so tighten the umask across listen. The
    // records are written only once we are listening: a failed bind leaves any existing host's
    // records alone.
    const previousUmask = process.umask(0o077);
    server.on("error", (error) => {
      process.umask(previousUmask);
      if (!server?.listening) reject(error);
      else console.error(`terminal host: ${error.message}`);
    });
    server.listen(socketPath, () => {
      process.umask(previousUmask);
      chmodSync(socketPath, 0o600);
      writeFileSync(`${socketPath}.token`, token, { mode: 0o600 });
      writeFileSync(`${socketPath}.pid`, String(process.pid), { mode: 0o600 });
      writeFileSync(`${socketPath}.owner.json`, JSON.stringify(owner), { mode: 0o600 });
      resolve();
    });
  });

  // Idle shutdown: no clients and no live sessions for idleMs means nothing here is worth
  // outliving. A live session always resets the clock, so an unattended terminal is never killed.
  if (idleMs > 0) {
    const period = Math.max(25, Math.floor(idleMs / 4));
    idleInterval = setInterval(() => {
      const alive = [...sessions.values()].some((session) => session.alive);
      if (connections.size === 0 && !alive && Date.now() - lastActive >= idleMs && idleTimer === undefined) {
        // Short grace: re-check once more so a connection accepted in the meantime cancels it.
        idleTimer = setTimeout(() => {
          idleTimer = undefined;
          const stillAlive = [...sessions.values()].some((session) => session.alive);
          if (connections.size === 0 && !stillAlive && Date.now() - lastActive >= idleMs) void close();
        }, 30);
      }
    }, period);
    idleInterval.unref();
  }

  return { owner, close };
};
