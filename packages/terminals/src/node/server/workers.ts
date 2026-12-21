/**
 * The server's connections to its workers, by worker id.
 *
 * The local worker is the terminal host of the server's state directory, adopted across restarts:
 * `ensureHost` starts it if it is not running and reuses the one that is, whether or not that host
 * is the one this server would have started. A host from another build or checkout is reported
 * (`hostStatus`), not replaced: replacing it would end every shell and agent inside it. Only the
 * user's restart replaces one.
 *
 * The host must run on Node (Bun never delivers pty output). The server is Node, so the runtime is
 * the server's own `process.execPath`; `CORVI_HOST_RUNTIME` overrides it for a test that runs under
 * Bun.
 *
 * A session id is the server's own and names one session across every worker, so a caller that
 * holds only an id finds its worker here (`clientOfSession`).
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { stateDir } from "@corvi/configuration/node";
import { LOCAL_WORKER, type WorkerId } from "@corvi/contracts/runners";
import {
  ensureHost,
  restartHost,
  type EnsureOptions,
  type HostClient,
  type SessionInfo,
} from "@corvi/workers/node/host-client";
import { hostBuildId } from "@corvi/workers/node/host-identity";
import type { RpcPeer } from "@corvi/workers/node/remote";
import { logFailure } from "./session-log.ts";

export type { HostClient, EnsureOptions, SessionInfo };

/** A session, and the worker that holds it. */
export type WorkerSession = SessionInfo & { readonly worker: WorkerId };

/** No connection to this worker: it is not the local one, and it has not connected. */
export class WorkerNotConnectedError extends Error {
  readonly worker: WorkerId;

  constructor(worker: WorkerId) {
    super(`the worker ${worker} is not connected`);
    this.worker = worker;
    this.name = "WorkerNotConnectedError";
  }
}

const socketPath = (): string => join(stateDir(), "host.sock");

/** The identity of the host code this server runs: a hash of the modules the host process runs.
 * Cached, so a `workerClient` call on every window tick does not re-read them. */
let buildId: string | undefined;
const buildIdOf = (): string => {
  if (buildId !== undefined) return buildId;
  try {
    buildId = hostBuildId();
  } catch (error) {
    // The build id is provenance, never compatibility: a host whose id differs is kept and
    // reported. So a scan that fails (a module it could not read) must not take every terminal
    // down with it; the host is described as an unknown build instead, which reads as a notice.
    logFailure("terminal host build id", error);
    buildId = "unknown";
  }
  return buildId;
};

/** What this server asks its local worker to be. One definition, so the client and the status read
 * cannot disagree about which host they are describing. */
export const localWorkerOptions = (): EnsureOptions => ({
  socket: socketPath(),
  checkout: process.cwd(),
  buildId: buildIdOf(),
  ...(process.env.CORVI_HOST_RUNTIME !== undefined ? { runtime: process.env.CORVI_HOST_RUNTIME } : {}),
});

/** What a worker on another machine said of itself when it connected. Every path is its own. */
export type RemoteWorkerFacts = {
  readonly name: string;
  /** What it was started with (`--label`), over what its host says of the machine. */
  readonly labels: Readonly<Record<string, string>>;
  readonly protocol: number;
  readonly buildId?: string;
  /** The directory it keeps the changes placed on it in. */
  readonly root: string;
  /** Where its own checkout's `corvi` is. */
  readonly cliDir: string;
  /** The socket its sessions reach Corvi's API through. */
  readonly api: string;
};

/** A worker on another machine, while either of its connections is up. */
type RemoteWorker = {
  facts: RemoteWorkerFacts;
  sessions?: HostClient;
  files?: RpcPeer;
};

const remotes = new Map<WorkerId, RemoteWorker>();
const remoteListeners = new Set<(worker: WorkerId) => void>();

/** Hear of a worker on another machine connecting or going away. */
export const onRemoteWorkerChange = (listener: (worker: WorkerId) => void): (() => void) => {
  remoteListeners.add(listener);
  return () => remoteListeners.delete(listener);
};

const remoteChanged = (worker: WorkerId): void => {
  for (const listener of remoteListeners) listener(worker);
};

const dropIfGone = (worker: WorkerId): void => {
  const remote = remotes.get(worker);
  if (remote !== undefined && remote.sessions === undefined && remote.files === undefined)
    remotes.delete(worker);
  remoteChanged(worker);
};

/** A worker's session connection arrived. A connection it had before is closed: the newest is the
 * one the machine is on. */
export const attachRemoteSessions = (
  worker: WorkerId,
  facts: RemoteWorkerFacts,
  client: HostClient,
): void => {
  const remote = remotes.get(worker) ?? { facts };
  remote.sessions?.close();
  remote.facts = facts;
  remote.sessions = client;
  remotes.set(worker, remote);
  // Not told where the API is: that address is this machine's own loopback (`announceApiAddress`).
  remoteChanged(worker);
};

/** The connection closed: forgotten unless a newer one took its place. */
export const detachRemoteSessions = (worker: WorkerId, client: HostClient): void => {
  const remote = remotes.get(worker);
  if (remote?.sessions !== client) return;
  delete remote.sessions;
  dropIfGone(worker);
};

/** A worker's second connection, for files, commands and copies. */
export const attachRemoteFiles = (worker: WorkerId, facts: RemoteWorkerFacts, peer: RpcPeer): void => {
  const remote = remotes.get(worker) ?? { facts };
  remote.files?.close();
  remote.facts = facts;
  remote.files = peer;
  remotes.set(worker, remote);
  remoteChanged(worker);
};

export const detachRemoteFiles = (worker: WorkerId, peer: RpcPeer): void => {
  const remote = remotes.get(worker);
  if (remote?.files !== peer) return;
  delete remote.files;
  dropIfGone(worker);
};

/** End both connections of a worker: its token was revoked. Its sessions live on where they are. */
export const disconnectRemoteWorker = (worker: WorkerId): void => {
  const remote = remotes.get(worker);
  remote?.sessions?.close();
  remote?.files?.close();
};

/** The workers on other machines that are connected now, and what each said. */
export const remoteWorkers = (): readonly { readonly id: WorkerId; readonly facts: RemoteWorkerFacts }[] =>
  [...remotes].filter(([id]) => workerConnected(id)).map(([id, { facts }]) => ({ id, facts }));

/** What a connected worker said of itself. */
export const remoteWorkerFacts = (worker: WorkerId): RemoteWorkerFacts | undefined =>
  remotes.get(worker)?.facts;

/** A worker's connection for files, commands and copies. */
export const workerFiles = (worker: WorkerId): RpcPeer => {
  const peer = remotes.get(worker)?.files;
  if (peer === undefined || peer.isClosed()) throw new WorkerNotConnectedError(worker);
  return peer;
};

const liveSessions = (worker: WorkerId): HostClient | undefined => {
  const client = remotes.get(worker)?.sessions;
  return client === undefined || client.isClosed() ? undefined : client;
};

/** Whether the server can reach this worker at all. The local one always: it is started when it is
 * first needed. One on another machine while both its connections are up. What a window on an
 * unconnected worker holds is unknown, not gone. */
export const workerConnected = (worker: WorkerId): boolean => {
  if (worker === LOCAL_WORKER) return true;
  const files = remotes.get(worker)?.files;
  return liveSessions(worker) !== undefined && files !== undefined && !files.isClosed();
};

/** Whether a worker is there to be asked. A read-only caller uses this to avoid starting the local
 * one: the navigator's window list must not spawn a pty owner just to find nothing in it. */
export const workerRunning = (worker: WorkerId): boolean =>
  worker === LOCAL_WORKER ? existsSync(socketPath()) : liveSessions(worker) !== undefined;

const connections = new Map<WorkerId, Promise<HostClient>>();

/** Where this server's API listens (`host:port`), once it does. */
let apiTarget: string | undefined;

/** The address a container session's API socket leads to. */
export const apiAddress = (): string | undefined => apiTarget;

/** Say where the server's API listens, and tell the workers already connected: their sessions
 * outlive a server, and the next one listens on another port. */
export const announceApiAddress = async (target: string): Promise<void> => {
  apiTarget = target;
  for (const connection of connections.values()) {
    const client = await connection.catch(() => undefined);
    if (client !== undefined && !client.isClosed()) await client.api(target).catch(() => undefined);
  }
  // A worker of another machine is not told: this address is this machine's own loopback, and
  // its sessions reach the API through the worker's connection.
};

/** The shared client of a worker. The local worker's is discarded on a failed start and on a
 * connection that has since closed, so the next call re-runs `ensureHost` (which starts or adopts)
 * instead of reusing a poisoned promise forever. */
export const workerClient = async (worker: WorkerId): Promise<HostClient> => {
  if (worker !== LOCAL_WORKER) {
    const client = liveSessions(worker);
    if (client === undefined) throw new WorkerNotConnectedError(worker);
    return client;
  }
  const current = connections.get(worker);
  if (current !== undefined) {
    const client = await current.catch(() => undefined);
    if (client !== undefined && !client.isClosed()) return client;
    if (connections.get(worker) === current) connections.delete(worker);
  }
  const started = ensureHost(localWorkerOptions()).then(async ({ client }) => {
    // A worker from before the server restarted still points its sessions at the old address. One
    // that does not know the request has no such sessions.
    if (apiTarget !== undefined) await client.api(apiTarget).catch(() => undefined);
    return client;
  });
  connections.set(worker, started);
  started.catch(() => {
    if (connections.get(worker) === started) connections.delete(worker);
  });
  return started;
};

/** The worker each session was last seen on. A session id is minted by the server and never
 * reused on another worker, so an entry stays true for the session's life; it is dropped when its
 * worker no longer lists the session. */
const workerOfSession = new Map<string, WorkerId>();

/** Say which worker a session was opened on, so it is found before any listing names it. */
export const rememberSession = (sessionId: string, worker: WorkerId): void => {
  workerOfSession.set(sessionId, worker);
};

/** Every session a running worker holds, live or retained-dead. A worker that is not running is
 * never started for the question, and holds nothing. */
export const sessionsOf = async (worker: WorkerId): Promise<WorkerSession[]> => {
  if (!workerRunning(worker)) return [];
  const sessions = (await (await workerClient(worker)).list()).map((session) => ({ ...session, worker }));
  const listed = new Set(sessions.map((session) => session.id));
  for (const [id, holder] of workerOfSession) {
    if (holder === worker && !listed.has(id)) workerOfSession.delete(id);
  }
  for (const session of sessions) workerOfSession.set(session.id, worker);
  return sessions;
};

/** The workers whose sessions the server can list now. */
const listedWorkers = (): readonly WorkerId[] => [
  LOCAL_WORKER,
  ...[...remotes.keys()].filter((worker) => liveSessions(worker) !== undefined),
];

/** How many living sessions a worker holds that `mine` says are the asker's. Throws when the
 * worker cannot be asked: "none" must never be the answer of a worker that did not answer. */
export const livingSessions = async (
  worker: WorkerId,
  mine: (session: WorkerSession) => boolean,
): Promise<number> =>
  (await (await workerClient(worker)).list()).filter(
    (session) => session.alive && mine({ ...session, worker }),
  ).length;

/** Every session on every worker that is running. */
export const listSessions = async (): Promise<WorkerSession[]> =>
  (await Promise.all(listedWorkers().map(sessionsOf))).flat();

/** The client of the worker that holds a session, for a caller that has only its id. Undefined
 * when no running worker has it. */
export const clientOfSession = async (sessionId: string): Promise<HostClient | undefined> => {
  const known = workerOfSession.get(sessionId);
  if (known !== undefined && workerRunning(known)) return workerClient(known);
  const found = (await listSessions()).find((session) => session.id === sessionId);
  return found === undefined ? undefined : workerClient(found.worker);
};

/** Replace the local worker: retire the host that is running, whatever it is, and start ours. Only
 * the user's restart calls this, because it ends every pty the old host held. */
export const restartLocalWorker = async (): Promise<void> => {
  const current = connections.get(LOCAL_WORKER);
  connections.delete(LOCAL_WORKER);
  const previous = await current?.catch(() => undefined);
  previous?.close();
  // The old host's sessions ended with it.
  for (const [session, holder] of workerOfSession) {
    if (holder === LOCAL_WORKER) workerOfSession.delete(session);
  }
  const restarted = await restartHost(localWorkerOptions());
  connections.set(LOCAL_WORKER, Promise.resolve(restarted.client));
};

/** Shut the local worker down and forget it. Used by a test that must leave no process behind; the
 * server itself lets the host outlive it, which is the point of the host. */
export const closeLocalWorker = async (): Promise<void> => {
  const current = connections.get(LOCAL_WORKER);
  connections.delete(LOCAL_WORKER);
  workerOfSession.clear();
  if (current === undefined) return;
  const client = await current.catch(() => undefined);
  await client?.shutdown().catch(() => undefined);
  client?.close();
};
