/**
 * The server's end of a worker on another machine: its two WebSocket connections.
 *
 * A worker dials the server (the server could not reach a laptop behind a router) and presents its
 * paired token. The first connection is its host's own protocol, as bytes: the server drives it
 * with the same client it drives this machine's worker with. The second carries everything else
 * (files, commands, copies, and the worker's sessions calling Corvi's API), so a large copy never
 * delays a keystroke.
 *
 * A worker whose protocol differs is refused before the upgrade, with both versions: it would be
 * driven wrongly. A build that differs is reported on the Workers page and accepted.
 */
import { createWebSocketStream } from "ws";

import { WorkerId } from "@corvi/contracts/runners";
import {
  attachRemoteFiles,
  attachRemoteSessions,
  detachRemoteFiles,
  detachRemoteSessions,
  type RemoteWorkerFacts,
} from "@corvi/terminals/node/workers";
import { HostClient } from "@corvi/workers/node/host-client";
import { rpcPeer, type FrameTransport, type RpcHandler, type RpcPeer } from "@corvi/workers/node/remote";
import { PROTOCOL } from "@corvi/workers/protocol";

import type { ServerWebSocket } from "../../capabilities/serve.ts";

export type WorkerChannel = "sessions" | "files";

/** The per-connection data of a worker's socket. */
export type WorkerSocket = {
  readonly worker: {
    readonly id: WorkerId;
    readonly channel: WorkerChannel;
    readonly facts: RemoteWorkerFacts;
    /** What this connection became, for its close. */
    client?: HostClient;
    peer?: RpcPeer;
    frames?: (frame: string | Uint8Array) => void;
    closed?: () => void;
  };
};

export const isWorkerSocket = (data: unknown): data is WorkerSocket =>
  typeof data === "object" && data !== null && "worker" in data;

/** What a worker says of itself as it connects, read from the request. Undefined when it is not
 * readable; a protocol that differs is answered with the reason. */
export const workerHello = (
  request: Request,
):
  | { readonly channel: WorkerChannel; readonly facts: RemoteWorkerFacts }
  | { readonly refused: string }
  | undefined => {
  const query = new URL(request.url).searchParams;
  const channel = query.get("channel");
  if (channel !== "sessions" && channel !== "files") return undefined;
  let said: Record<string, unknown>;
  try {
    said = JSON.parse(Buffer.from(query.get("hello") ?? "", "base64url").toString("utf8")) as Record<
      string,
      unknown
    >;
  } catch {
    return undefined;
  }
  if (
    typeof said.protocol !== "number" ||
    typeof said.root !== "string" ||
    typeof said.cliDir !== "string" ||
    typeof said.api !== "string"
  )
    return undefined;
  if (said.protocol !== PROTOCOL)
    return {
      refused: `this worker speaks protocol ${said.protocol} and the server speaks ${PROTOCOL}: update the older of the two`,
    };
  const labels = Object.fromEntries(
    Object.entries((said.labels as Record<string, unknown> | undefined) ?? {}).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string",
    ),
  );
  return {
    channel,
    facts: {
      name: typeof said.name === "string" && said.name.trim() !== "" ? said.name.trim() : "worker",
      labels,
      protocol: said.protocol,
      ...(typeof said.buildId === "string" ? { buildId: said.buildId } : {}),
      root: said.root,
      cliDir: said.cliDir,
      api: said.api,
    },
  };
};

/** How much may wait to be sent before a copy pauses. */
const HIGH_WATER_BYTES = 4 * 1024 * 1024;

const transportOf = (ws: ServerWebSocket<WorkerSocket>): FrameTransport => ({
  send: (frame) => {
    if (ws.readyState === ws.OPEN) ws.send(frame);
  },
  drained: async () => {
    while (ws.readyState === ws.OPEN && ws.bufferedAmount > HIGH_WATER_BYTES)
      await new Promise((resolve) => setTimeout(resolve, 5));
  },
  onFrame: (listener) => {
    ws.data.worker.frames = listener;
  },
  onClose: (listener) => {
    ws.data.worker.closed = listener;
  },
  close: () => ws.close(),
});

/** The WebSocket handlers `server.ts` dispatches to for a worker's socket. `answers` is what the
 * server does for a worker that asks. */
/** What a WebSocket server calls for a worker's socket. */
export type WorkerSocketHandlers = {
  readonly open: (ws: ServerWebSocket<WorkerSocket>) => void;
  readonly message: (ws: ServerWebSocket<WorkerSocket>, message: string | Uint8Array) => void;
  readonly close: (ws: ServerWebSocket<WorkerSocket>) => void;
};

export const workerSockets = (answers: Readonly<Record<string, RpcHandler>>): WorkerSocketHandlers => ({
  open(ws: ServerWebSocket<WorkerSocket>): void {
    const { id, channel, facts } = ws.data.worker;
    if (channel === "files") {
      const peer = rpcPeer(transportOf(ws), answers);
      ws.data.worker.peer = peer;
      attachRemoteFiles(id, facts, peer);
      return;
    }
    const stream = createWebSocketStream(ws);
    stream.on("error", () => stream.destroy());
    void HostClient.over(stream).then(
      (client) => {
        ws.data.worker.client = client;
        if (ws.readyState === ws.OPEN) attachRemoteSessions(id, facts, client);
        else client.close();
      },
      (error: unknown) => {
        console.error(`worker ${facts.name}: its host did not answer: ${String(error)}`);
        ws.close();
      },
    );
  },
  message(ws: ServerWebSocket<WorkerSocket>, message: string | Uint8Array): void {
    // A session connection is read as a stream of its own.
    ws.data.worker.frames?.(message);
  },
  close(ws: ServerWebSocket<WorkerSocket>): void {
    const { id, client, peer, closed } = ws.data.worker;
    closed?.();
    if (client !== undefined) {
      client.close();
      detachRemoteSessions(id, client);
    }
    if (peer !== undefined) detachRemoteFiles(id, peer);
  },
});

/** A device's id as its worker's. */
export const workerIdOf = (deviceId: string): WorkerId => WorkerId.make(deviceId);
