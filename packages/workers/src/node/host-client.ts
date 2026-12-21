/**
 * The server's client for the terminal host: start-or-adopt, then drive it.
 *
 * `ensureHost` reads the host's owner record and adopts the running host. A different checkout,
 * build or protocol is reported in `stale` rather than acted on: the protocol is the compatibility
 * contract, and replacing a host ends every pty inside it. So `restartHost` is the only thing here
 * that retires a host, and its one caller is the user. A transient failure (refused connection,
 * handshake or info timeout) is retried and never becomes a signal to a possibly-live host; only
 * records whose pid is not a verified live host are unlinked. The check-and-spawn is serialized
 * with an exclusive `<socket>.lock`, so two servers starting at once cannot both spawn a host.
 *
 * `HostClient` wraps one connection: requests and replies matched by `requestId`, and
 * `onData`/`onExit` for the streaming half. Data carries `(incarnation, seq)`, and the client
 * keys its received offsets on `(id, incarnation)`, so a killed-and-reopened id is never confused
 * with its predecessor and `attach` can resume without duplication. A socket close rejects every
 * pending call at once. `close()` only detaches: the host and its ptys live on.
 */
import { existsSync, linkSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { connect, type Socket } from "node:net";
import type { Duplex } from "node:stream";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  BACKEND_UNAVAILABLE,
  NO_SUCH_SESSION,
  PROTOCOL,
  PROTOCOL_WITH_ENV,
  type Backend,
  type EnvironmentImage,
  type Owner,
  type SessionContainer,
  type SessionEnvironment,
  type SessionInfo,
  type WorkerFacts,
} from "../protocol.ts";
import { identityOf, mismatches, type HostIdentity, type HostMismatch } from "./host-identity.ts";

export { PROTOCOL };
export type HostOwner = Owner;
export type { Backend, SessionEnvironment, SessionInfo, WorkerFacts };

export type EnsureOptions = {
  readonly socket: string;
  readonly checkout: string;
  /** What this caller's host code is, as `identity.ts` computes it from the modules on disk. */
  readonly buildId: string;
  /** Idle shutdown passed to a host this client starts; omitted or 0 disables it. */
  readonly idleMs?: number;
  /** The executable that runs `main.ts`. Defaults to this process; tests pass `"node"` because
   * the pty path must run under Node, not Bun. */
  readonly runtime?: string;
};

/** The identity this caller asks a host for. */
export const identityOfOptions = (options: EnsureOptions): HostIdentity => ({
  checkout: options.checkout,
  buildId: options.buildId,
  protocol: PROTOCOL,
});

export type EnsureResult = {
  readonly client: HostClient;
  /** The host was already running when we asked, whether or not it is ours. */
  readonly adopted: boolean;
  /** Why the running host is not the one this caller would have started; empty when it is ours.
   * Non-empty means the host was kept anyway, for the user to restart when it suits them. */
  readonly stale: readonly HostMismatch[];
};

export type AttachResult = {
  readonly alive: boolean;
  readonly incarnation: number;
  readonly oldestSeq: number;
  readonly truncated: boolean;
  readonly exitCode?: number;
  readonly signal?: number;
};

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const processAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** `(id, incarnation)` keys the received-offset map so a reused id starts fresh. */
const receivedKey = (id: string, incarnation: number): string => `${id}#${incarnation}`;

/** The host refused a request: `request` says which (for a log), `reason` the host's own words
 * (for a person). Its message is both. */
export class HostRefusal extends Error {
  readonly request: string;
  readonly reason: string;
  constructor(request: string, reason: string) {
    super(`${request}: ${reason}`);
    this.name = "HostRefusal";
    this.request = request;
    this.reason = reason;
  }
}

const expectOk = (reply: Record<string, unknown>, what: string): Record<string, unknown> => {
  if (reply.type === "error") throw new HostRefusal(what, String(reply.message));
  return reply;
};

/** The host answered that it does not have the session: it ended long ago, or this is another
 * host than the one that ran it. */
export class SessionNotFoundError extends Error {
  readonly sessionId: string;

  constructor(sessionId: string) {
    super(`no such session: ${sessionId}`);
    this.sessionId = sessionId;
    this.name = "SessionNotFoundError";
  }
}

/** The host cannot run a session on the backend it was asked for. */
export class BackendUnavailableError extends Error {
  readonly backend: Backend;

  constructor(backend: Backend, message: string) {
    super(message);
    this.backend = backend;
    this.name = "BackendUnavailableError";
  }
}

/** What a host from before workers said about themselves is: the machine this client runs on,
 * since such a host is only ever this machine's, and the one backend there was. */
const FACTS_BEFORE_WORKERS: WorkerFacts = {
  labels: { os: process.platform, arch: process.arch },
  backends: ["host"],
};

/** How long the host may take to find its runtime and list its images (`images.list`), and to
 * remove one image: what `container.ts` gives those programs, and a margin. */
const IMAGES_LIST_TIMEOUT_MS = 45_000;
const IMAGE_REMOVE_TIMEOUT_MS = 65_000;

export class HostClient {
  private readonly socket: Duplex;
  private nextId = 0;
  private readonly pending = new Map<
    number,
    { resolve: (value: Record<string, unknown>) => void; reject: (error: Error) => void }
  >();
  private readonly dataListeners = new Map<
    string,
    ((data: Buffer, incarnation: number, seq: number) => void)[]
  >();
  private readonly exitListeners = new Map<
    string,
    ((exitCode: number, signal: number, incarnation: number) => void)[]
  >();
  /** Errors the host sent that are not a reply to a pending call (e.g. a parse failure). */
  private readonly errorListeners = new Set<(error: { request: string; message: string }) => void>();
  /** Highest byte offset received per `(id, incarnation)`. */
  private readonly received = new Map<string, number>();
  /** The incarnation this client last saw for an id, used as the default `since` on re-attach. */
  private readonly activeIncarnation = new Map<string, number>();
  private buffer = "";
  private closed = false;
  /** The protocol the host speaks, as its welcome said. */
  private protocol = PROTOCOL;
  /** Who is behind on what this connection delivered; it is not read while anyone is. */
  private readonly readingPausedBy = new Set<string>();

  private constructor(socket: Duplex) {
    this.socket = socket;
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => this.receive(chunk));
    socket.on("error", () => socket.destroy());
    // A dead host must not leave every in-flight call waiting out its timeout, and a caller that
    // caches this client must be able to tell it is gone.
    socket.on("close", () => {
      this.closed = true;
      this.rejectPending(new Error("the host connection closed"));
    });
  }

  /** A client over a connection that is already the host's and already let in: a worker on
   * another machine dials the server and says hello to its own host before it joins the two. The
   * host is asked what it is, so the client speaks its protocol. */
  static async over(stream: Duplex): Promise<HostClient> {
    const client = new HostClient(stream);
    try {
      await client.describe();
      return client;
    } catch (error) {
      client.close();
      throw error;
    }
  }

  /** Whether the connection has closed. A cached client is discarded when this is true. */
  isClosed(): boolean {
    return this.closed;
  }

  private rejectPending(error: Error): void {
    for (const { reject } of this.pending.values()) reject(error);
    this.pending.clear();
  }

  private receive(chunk: string): void {
    this.buffer += chunk;
    for (;;) {
      const newline = this.buffer.indexOf("\n");
      if (newline === -1) break;
      const line = this.buffer.slice(0, newline);
      this.buffer = this.buffer.slice(newline + 1);
      if (line.trim() === "") continue;
      this.dispatch(JSON.parse(line) as Record<string, unknown>);
    }
  }

  private dispatch(message: Record<string, unknown>): void {
    if (message.type === "data" && typeof message.id === "string" && typeof message.data === "string") {
      const data = Buffer.from(message.data, "base64");
      const seq = typeof message.seq === "number" ? message.seq : 0;
      const incarnation = typeof message.incarnation === "number" ? message.incarnation : 0;
      const key = receivedKey(message.id, incarnation);
      this.received.set(key, Math.max(this.received.get(key) ?? 0, seq + data.length));
      // A copy: a listener may remove itself, and that must not skip the next one.
      for (const listener of [...(this.dataListeners.get(message.id) ?? [])])
        listener(data, incarnation, seq);
      return;
    }
    if (message.type === "exit" && typeof message.id === "string") {
      const code = typeof message.exitCode === "number" ? message.exitCode : 0;
      const signal = typeof message.signal === "number" ? message.signal : 0;
      const incarnation = typeof message.incarnation === "number" ? message.incarnation : 0;
      // A copy: a hub's exit listener removes itself, and that must not skip the next one.
      for (const listener of [...(this.exitListeners.get(message.id) ?? [])])
        listener(code, signal, incarnation);
      return;
    }
    if (typeof message.requestId === "number") {
      const waiter = this.pending.get(message.requestId);
      if (waiter) {
        this.pending.delete(message.requestId);
        waiter.resolve(message);
        return;
      }
    }
    // An error that is not a reply to a pending call still reaches a listener rather than being
    // dropped: a parse failure carries no requestId, and a reply can outlive its caller.
    if (message.type === "error") {
      const error = {
        request: typeof message.request === "string" ? message.request : "unknown",
        message: typeof message.message === "string" ? message.message : "unknown error",
      };
      for (const listener of this.errorListeners) listener(error);
    }
  }

  /** `timeout` is how long the host may take to answer: a request the host answers by running a
   * slow program says so. */
  private call(message: Record<string, unknown>, timeout = 5000): Promise<Record<string, unknown>> {
    // A detached client has no host to answer, so a late call fails at once instead of waiting
    // out the timeout (the close handler rejects calls already in flight).
    if (this.socket.destroyed) return Promise.reject(new Error("the host connection is closed"));
    const requestId = ++this.nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        reject(new Error(`host request timed out: ${String(message.type)}`));
      }, timeout);
      this.pending.set(requestId, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
      this.socket.write(`${JSON.stringify({ ...message, requestId })}\n`);
    });
  }

  /** Say where Corvi's API is now, for the API sockets of the worker's sessions. */
  async api(target: string): Promise<void> {
    expectOk(await this.call({ type: "host.api", target }), "host.api");
  }

  async info(): Promise<HostOwner> {
    return (await this.describe()).owner;
  }

  /** The host's ownership record and what it is as a worker. */
  async describe(): Promise<{ readonly owner: HostOwner; readonly worker: WorkerFacts }> {
    const reply = expectOk(await this.call({ type: "host.info" }), "host.info");
    const owner = reply.owner as HostOwner;
    this.protocol = owner.protocol;
    return { owner, worker: (reply.worker as WorkerFacts | undefined) ?? FACTS_BEFORE_WORKERS };
  }

  async open(
    id: string,
    options: {
      cwd: string;
      command?: string[];
      cols?: number;
      rows?: number;
      environment?: SessionEnvironment;
      backend?: Backend;
      /** What a `container` session runs in. */
      container?: SessionContainer;
      metadata?: Record<string, string>;
    },
  ): Promise<{ opened: boolean; incarnation: number }> {
    const backend = options.backend ?? "host";
    const answer = await this.call({
      type: "session.open",
      id,
      cwd: options.cwd,
      command: options.command,
      cols: options.cols ?? 80,
      rows: options.rows ?? 24,
      ...this.environmentFields(options.environment, backend),
      ...(options.container !== undefined ? { container: options.container } : {}),
      metadata: options.metadata,
    });
    if (answer.type === "error" && answer.code === BACKEND_UNAVAILABLE)
      throw new BackendUnavailableError(backend, String(answer.message));
    const reply = expectOk(answer, `open ${id}`);
    const incarnation = typeof reply.incarnation === "number" ? reply.incarnation : 0;
    this.activeIncarnation.set(id, incarnation);
    return { opened: Boolean(reply.opened), incarnation };
  }

  /** The environment and backend as the host's protocol states them. A host from before
   * `environment` takes the whole environment as `env` and knows one backend; what it cannot be
   * asked for is refused here, since it would ignore the field and open the session anyway. This
   * is a migration: remove it with `PROTOCOL_WITH_ENV` once no such host can still be running. */
  private environmentFields(
    environment: SessionEnvironment | undefined,
    backend: Backend,
  ): Record<string, unknown> {
    if (this.protocol > PROTOCOL_WITH_ENV) return { environment, backend };
    if (backend !== "host")
      throw new BackendUnavailableError(backend, `this terminal host is too old for a ${backend} backend`);
    if (environment === undefined) return {};
    if (environment.inherit)
      throw new Error("this terminal host is too old to open a session on its own environment");
    return { env: environment.set };
  }

  /** Attach, resuming from `since` (default: the highest offset this connection has seen for the
   * id's current incarnation). The reply states the final state and whether bytes before `since`
   * had already been dropped. */
  async attach(id: string, since?: number): Promise<AttachResult> {
    const active = this.activeIncarnation.get(id);
    const from = since ?? (active !== undefined ? (this.received.get(receivedKey(id, active)) ?? 0) : 0);
    const answer = await this.call({ type: "session.attach", id, since: from });
    if (answer.type === "error" && answer.code === NO_SUCH_SESSION) throw new SessionNotFoundError(id);
    const reply = expectOk(answer, `attach ${id}`);
    const incarnation = typeof reply.incarnation === "number" ? reply.incarnation : 0;
    this.activeIncarnation.set(id, incarnation);
    return {
      alive: Boolean(reply.alive),
      incarnation,
      oldestSeq: typeof reply.oldestSeq === "number" ? reply.oldestSeq : 0,
      truncated: Boolean(reply.truncated),
      ...(typeof reply.exitCode === "number" ? { exitCode: reply.exitCode } : {}),
      ...(typeof reply.signal === "number" ? { signal: reply.signal } : {}),
    };
  }

  /** Every session the host retains, live or dead, with the metadata a restarting server needs to
   * re-associate its registry. */
  async list(): Promise<SessionInfo[]> {
    return (
      (expectOk(await this.call({ type: "session.list" }), "session.list").sessions as SessionInfo[]) ?? []
    );
  }

  /** The images the worker's runtime built for Containerfiles. */
  async images(): Promise<readonly EnvironmentImage[]> {
    return (
      (expectOk(await this.call({ type: "images.list" }, IMAGES_LIST_TIMEOUT_MS), "images.list")
        .images as EnvironmentImage[]) ?? []
    );
  }

  /** Remove these built images; what the runtime refuses is said per tag. */
  async removeImages(tags: readonly string[]): Promise<{
    readonly removed: readonly string[];
    readonly failed: readonly { tag: string; reason: string }[];
  }> {
    // The host removes them one at a time, each given a minute.
    const reply = expectOk(
      await this.call(
        { type: "images.remove", tags },
        IMAGES_LIST_TIMEOUT_MS + tags.length * IMAGE_REMOVE_TIMEOUT_MS,
      ),
      "images.remove",
    );
    return {
      removed: (reply.removed as string[] | undefined) ?? [],
      failed: (reply.failed as { tag: string; reason: string }[] | undefined) ?? [],
    };
  }

  async detach(id: string): Promise<void> {
    expectOk(await this.call({ type: "session.detach", id }), `detach ${id}`);
  }

  /** Write to the shell. Resolves to whether the host applied it (a dead or unknown id is
   * `false`) and never rejects: a closed host should not surface an unhandled rejection from a
   * best-effort keystroke. A string caller is text and is encoded as UTF-8; a byte caller is passed
   * through unchanged, because input (a DEFAULT-encoded mouse report) need not be valid UTF-8. */
  async write(id: string, data: string | Uint8Array): Promise<boolean> {
    try {
      const bytes = typeof data === "string" ? Buffer.from(data, "utf8") : Buffer.from(data);
      const reply = expectOk(
        await this.call({ type: "session.write", id, data: bytes.toString("base64") }),
        `write ${id}`,
      );
      return Boolean(reply.applied);
    } catch {
      return false;
    }
  }

  async resize(id: string, cols: number, rows: number): Promise<boolean> {
    try {
      return Boolean(
        expectOk(await this.call({ type: "session.resize", id, cols, rows }), `resize ${id}`).applied,
      );
    } catch {
      return false;
    }
  }

  async kill(id: string): Promise<void> {
    expectOk(await this.call({ type: "session.kill", id }), `kill ${id}`);
  }

  onData(id: string, listener: (data: Buffer, incarnation: number, seq: number) => void): void {
    const listeners = this.dataListeners.get(id) ?? [];
    listeners.push(listener);
    this.dataListeners.set(id, listeners);
  }

  /** Remove a data listener, so a closed attachment does not leak. */
  offData(id: string, listener: (data: Buffer, incarnation: number, seq: number) => void): void {
    const listeners = this.dataListeners.get(id);
    if (listeners === undefined) return;
    const at = listeners.indexOf(listener);
    if (at !== -1) listeners.splice(at, 1);
  }

  onExit(id: string, listener: (exitCode: number, signal: number, incarnation: number) => void): void {
    const listeners = this.exitListeners.get(id) ?? [];
    listeners.push(listener);
    this.exitListeners.set(id, listeners);
  }

  /** Remove an exit listener, so a closed attachment does not leak. */
  offExit(id: string, listener: (exitCode: number, signal: number, incarnation: number) => void): void {
    const listeners = this.exitListeners.get(id);
    if (listeners === undefined) return;
    const at = listeners.indexOf(listener);
    if (at !== -1) listeners.splice(at, 1);
  }

  /** Stop reading from the host until `holder` (and every other holder) resumes. Replies and other
   * sessions' output wait as well, so hold it only while working through what already arrived. */
  pauseReading(holder: string): void {
    this.readingPausedBy.add(holder);
    this.socket.pause();
  }

  /** Let go of a pause. Does nothing for a holder that has none. */
  resumeReading(holder: string): void {
    if (this.readingPausedBy.delete(holder) && this.readingPausedBy.size === 0) this.socket.resume();
  }

  /** Errors the host sent that do not answer a pending call; never dropped. */
  onError(listener: (error: { request: string; message: string }) => void): void {
    this.errorListeners.add(listener);
  }

  close(): void {
    this.socket.destroy();
  }

  async shutdown(): Promise<void> {
    expectOk(await this.call({ type: "host.shutdown" }), "host.shutdown");
  }

  static async connect(socketPath: string): Promise<HostClient> {
    const socket = await new Promise<Socket>((resolve, reject) => {
      const candidate = connect(socketPath);
      candidate.once("connect", () => resolve(candidate));
      candidate.once("error", reject);
    });
    const client = new HostClient(socket);
    try {
      const token = readFileSync(`${socketPath}.token`, "utf8").trim();
      const reply = await client.call({ type: "hello", token });
      if (reply.type === "error") throw new Error(`host refused the handshake: ${String(reply.message)}`);
      // The welcome names the host, so a client that never asks for `info` still speaks its protocol.
      const owner = reply.owner as Partial<HostOwner> | undefined;
      if (typeof owner?.protocol === "number") client.protocol = owner.protocol;
      return client;
    } catch (error) {
      // A failed handshake must not leave the socket open (the retry loop would leak one per try).
      client.close();
      throw error;
    }
  }
}

/** Connect and read the owner record, closing the socket on any failure so a retry loop cannot
 * leak connections. */
const connectAndInfo = async (socketPath: string): Promise<{ client: HostClient; owner: HostOwner }> => {
  const client = await HostClient.connect(socketPath);
  try {
    return { client, owner: await client.info() };
  } catch (error) {
    client.close();
    throw error;
  }
};

const hostScript = fileURLToPath(new URL("./host/main.ts", import.meta.url));

/** The host entry as a command line names it: this package's `host/main.ts`, from whichever
 * checkout started it, and the two places it was before: `@corvi/terminals` and, earlier, the
 * server's `src/terminals/host/main.ts`. A host started from any of them is a host: it speaks the
 * same protocol and the server adopts it through its socket. The proof that a pid is *our* host is the socket path in
 * the same command line; the entry only says the process is a host at all. Accepting any of them
 * keeps a host that is briefly unresponsive from reading as unverified, having its records
 * removed, and being orphaned beside a second host. The older entries are a migration: remove
 * them once no host started before the moves can still be running. */
const HOST_ENTRIES = [
  "/workers/src/node/host/main.ts",
  "/terminals/src/node/host/main.ts",
  "/src/terminals/host/main.ts",
] as const;

/** Read the owner record, whether or not the process is still there. */
const readOwner = (socketPath: string): HostOwner | undefined => {
  const path = `${socketPath}.owner.json`;
  if (!existsSync(path)) return undefined;
  try {
    return JSON.parse(readFileSync(path, "utf8")) as HostOwner;
  } catch {
    return undefined;
  }
};

const removeRecords = (socketPath: string): void => {
  for (const path of [`${socketPath}.token`, `${socketPath}.pid`, `${socketPath}.owner.json`, socketPath]) {
    try {
      unlinkSync(path);
    } catch {
      // already gone
    }
  }
};

/** Is `pid` the host for this socket? On Linux the command line is the proof. Off Linux there is
 * no portable way to read a command line, so the check weakens to "the pid is alive and the owner
 * record was written in the past"; a `ps -o command=` implementation belongs there. */
const verifiedHostPid = (owner: HostOwner, socketPath: string): boolean => {
  if (!processAlive(owner.pid)) return false;
  if (process.platform === "linux") {
    try {
      const cmdline = readFileSync(`/proc/${owner.pid}/cmdline`, "utf8");
      return HOST_ENTRIES.some((entry) => cmdline.includes(entry)) && cmdline.includes(socketPath);
    } catch {
      return false;
    }
  }
  const started = Date.parse(owner.startedAt);
  return Number.isFinite(started) && started <= Date.now();
};

/** Stop the host that is running at `socketPath`, and remove the records that describe it. This is
 * the restart's own hand: the graceful path is authenticated, and the signal path only ever touches
 * a pid `verifiedHostPid` accepts. */
const stopHost = async (socketPath: string): Promise<void> => {
  const owner = readOwner(socketPath);
  try {
    const client = await HostClient.connect(socketPath);
    try {
      await client.shutdown();
    } finally {
      client.close();
    }
  } catch {
    // no handshake; fall through to signals
  }
  if (owner !== undefined && verifiedHostPid(owner, socketPath)) {
    try {
      process.kill(owner.pid, "SIGTERM");
    } catch {
      // gone
    }
    for (let i = 0; i < 50 && processAlive(owner.pid); i++) await sleep(20);
    if (processAlive(owner.pid)) {
      try {
        process.kill(owner.pid, "SIGKILL");
      } catch {
        // gone
      }
    }
  }
};

type Inspection =
  | { readonly kind: "none" }
  | { readonly kind: "transient"; readonly error: string }
  | { readonly kind: "host"; readonly client: HostClient; readonly owner: HostOwner };

const inspect = async (socketPath: string): Promise<Inspection> => {
  if (!existsSync(socketPath)) return { kind: "none" };
  try {
    const { client, owner } = await connectAndInfo(socketPath);
    return { kind: "host", client, owner };
  } catch (error) {
    return { kind: "transient", error: error instanceof Error ? error.message : String(error) };
  }
};

/** The owner record of a host that is still alive, read from disk. Asking this connects to
 * nothing, so it neither starts nor stops a host, and it answers while the host is idle. */
export const liveHostOwner = (socketPath: string): HostOwner | undefined => {
  const owner = readOwner(socketPath);
  return owner !== undefined && processAlive(owner.pid) ? owner : undefined;
};

type Held =
  | { readonly kind: "ours"; readonly client: HostClient }
  | { readonly kind: "kept"; readonly client: HostClient; readonly stale: readonly HostMismatch[] };

/** A running host, kept as it is: replacing it would end every shell, agent and script run inside
 * it, so a difference is something to report and let the user act on. */
const claim = (client: HostClient, owner: HostOwner, options: EnsureOptions): Held => {
  const stale = mismatches(identityOfOptions(options), identityOf(owner));
  return stale.length === 0 ? { kind: "ours", client } : { kind: "kept", client, stale };
};

const held = (claimed: Held, adopted: boolean): EnsureResult => ({
  client: claimed.client,
  adopted,
  stale: claimed.kind === "kept" ? claimed.stale : [],
});

/** Serialize check-and-spawn across processes. The holder pid is written to a temp file and
 * `link`ed into place (atomic), so a reader never sees an empty lock; a lock whose holder is
 * empty, non-positive or dead is reclaimed. */
const withLock = async <T>(socketPath: string, body: () => Promise<T>): Promise<T> => {
  const lockPath = `${socketPath}.lock`;
  const deadline = Date.now() + 10_000;
  for (;;) {
    const tmp = `${lockPath}.${process.pid}.tmp`;
    try {
      mkdirSync(dirname(lockPath), { recursive: true });
      writeFileSync(tmp, String(process.pid), { mode: 0o600 });
      try {
        linkSync(tmp, lockPath);
      } finally {
        try {
          unlinkSync(tmp);
        } catch {
          // already removed
        }
      }
      try {
        return await body();
      } finally {
        try {
          unlinkSync(lockPath);
        } catch {
          // already gone
        }
      }
    } catch (error) {
      try {
        unlinkSync(tmp);
      } catch {
        // never created
      }
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      let holder = NaN;
      try {
        holder = Number(readFileSync(lockPath, "utf8").trim());
      } catch {
        // vanished between link and read
      }
      if (!Number.isFinite(holder) || holder <= 0 || !processAlive(holder)) {
        try {
          unlinkSync(lockPath);
        } catch {
          // someone else got it
        }
        continue;
      }
      if (Date.now() > deadline)
        throw new Error(`the lock at ${lockPath} is held by pid ${holder}`, { cause: error });
      await sleep(50);
    }
  }
};

const spawnHost = async (options: EnsureOptions, depth = 0): Promise<EnsureResult> => {
  if (depth > 2) throw new Error(`could not start a host of our own at ${options.socket}`);
  // Bun loads node-pty but never delivers a byte of pty output; a host spawned by it would look
  // alive and be silent. The server runs on Node, so this only catches a caller that forgot.
  if (options.runtime === undefined && process.versions.bun !== undefined) {
    throw new Error('the terminal host needs Node — Bun never delivers pty output; pass runtime: "node"');
  }
  const env = { ...process.env };
  if (process.versions.electron !== undefined) env.ELECTRON_RUN_AS_NODE = "1";
  const child = spawn(
    options.runtime ?? process.execPath,
    [
      hostScript,
      "--socket",
      options.socket,
      "--checkout",
      options.checkout,
      "--build-id",
      options.buildId,
      ...(options.idleMs !== undefined && options.idleMs > 0 ? ["--idle-ms", String(options.idleMs)] : []),
    ],
    { detached: true, stdio: "ignore", env },
  );
  child.unref();

  const deadline = Date.now() + 10_000;
  for (;;) {
    if (existsSync(`${options.socket}.token`) && existsSync(options.socket)) {
      try {
        const { client, owner } = await connectAndInfo(options.socket);
        // Our own child is the usual case, and it is not "adopted". A host that won the bind with
        // an identity of its own is: it was already there when this client asked.
        const claimed = claim(client, owner, options);
        return held(claimed, claimed.kind !== "ours");
      } catch {
        // still coming up
      }
    }
    if (Date.now() > deadline) throw new Error(`the host did not come up at ${options.socket}`);
    await sleep(25);
  }
};

const ensureUnlocked = async (options: EnsureOptions): Promise<EnsureResult> => {
  const first = await inspect(options.socket);
  if (first.kind === "host") {
    return held(claim(first.client, first.owner, options), true);
  }
  if (first.kind === "transient") {
    // A transient failure is never a reason to signal a pid. Retry; only unlink records when no
    // verified live host owns them.
    const owner = readOwner(options.socket);
    const verified = owner !== undefined && verifiedHostPid(owner, options.socket);
    const deadline = Date.now() + (verified ? 5000 : 1000);
    for (;;) {
      await sleep(100);
      const again = await inspect(options.socket);
      if (again.kind === "host") return held(claim(again.client, again.owner, options), true);
      if (again.kind === "none") break;
      if (Date.now() > deadline) {
        if (!verified) {
          removeRecords(options.socket);
          break;
        }
        throw new Error(`a live host holds ${options.socket} but did not answer: ${first.error}`);
      }
    }
  }
  return spawnHost(options);
};

/** Start-or-adopt, serialized across processes. The returned client is connected and handshaken;
 * the caller owns whether it closes (detach) or not (adopt). */
export const ensureHost = async (options: EnsureOptions): Promise<EnsureResult> =>
  withLock(options.socket, () => ensureUnlocked(options));

/** Replace the running host with one of ours, whatever it was. Only a user asks for this: it ends
 * every pty the old host held, so it is never this module's own decision. */
export const restartHost = async (options: EnsureOptions): Promise<EnsureResult> =>
  withLock(options.socket, async () => {
    await stopHost(options.socket);
    removeRecords(options.socket);
    return ensureUnlocked(options);
  });
