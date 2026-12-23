/**
 * A worker on a machine of its own: it holds sessions for a server somewhere else.
 *
 * The sessions are held by the same terminal host a server starts on its own machine, detached, so
 * they outlive this process as they outlive a server. This process is what joins that host to the
 * server: it dials out (a server cannot reach a laptop behind a router), twice, and keeps dialling
 * when a connection drops. The host keeps what its sessions printed meanwhile, and the server
 * reads on from where it was.
 *
 * - The first connection is the host's own protocol, passed through as bytes.
 * - The second answers the server's requests about the changes placed here (files, commands,
 *   copies) and carries the calls this machine's sessions make to Corvi's API: `corvi` in a session
 *   reaches a socket of this process, and no session holds a credential of the server.
 */
import { chmodSync, mkdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { connect } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";

import { ensureHost } from "@corvi/workers/node/host-client";
import { hostBuildId } from "@corvi/workers/node/host-identity";
import {
  agentStateRoot,
  poolsAskedFrom,
  rpcPeer,
  servedHolder,
  sharePools,
  workerService,
  type FrameTransport,
  type RpcPeer,
} from "@corvi/workers/node/remote";
import { PROTOCOL } from "@corvi/workers/protocol";

export type WorkerOptions = {
  /** The server, as its pairing gave it. */
  readonly url: string;
  readonly token: string;
  /** Where this worker keeps everything: its host's socket, the changes placed here, its API socket. */
  readonly stateDir: string;
  readonly name?: string;
  /** Called with what a person running the worker should read. */
  readonly log?: (line: string) => void;
  /** The longest wait between two tries to connect; shorter in a test. */
  readonly maxBackoffMs?: number;
};

export type Refusal = {
  readonly reason: string;
  /** The server does not know this machine any more: it was removed there. */
  readonly removed: boolean;
};

export type WorkerHandle = {
  /** Stop dialling and close both connections. The host and its sessions stay. */
  readonly close: () => Promise<void>;
  /** Resolves when the server refuses this worker for good (a revoked token, another protocol). */
  readonly refused: Promise<Refusal>;
};

/** This checkout's root, and where its `corvi` is. */
const checkoutRoot = fileURLToPath(new URL("../../../", import.meta.url)).replace(/\/$/, "");
const cliDir = join(checkoutRoot, "apps", "cli-and-mcp", "bin");

const HIGH_WATER_BYTES = 4 * 1024 * 1024;

/** The largest request body a session's `corvi` call is sent on with. */
const API_BODY_LIMIT = 32 * 1024 * 1024;

/** The server's answers that end the trying: nothing this process does will change them. */
const FINAL = new Set([401, 403, 409]);

export const startWorker = async (options: WorkerOptions): Promise<WorkerHandle> => {
  const log = options.log ?? ((line: string) => console.log(line));
  const hostSocket = join(options.stateDir, "host.sock");
  const apiSocket = join(options.stateDir, "api.sock");
  // The state is this user's alone: the token's file, and a socket that reaches the server's API.
  mkdirSync(options.stateDir, { recursive: true, mode: 0o700 });
  chmodSync(options.stateDir, 0o700);
  mkdirSync(join(options.stateDir, "changes"), { recursive: true });
  // Where it really is, as git and the agents there name it: the server tells the two machines'
  // paths apart by this one, and a link in the way (`/tmp` on macOS) would make it another.
  const root = realpathSync(join(options.stateDir, "changes"));

  const buildId = hostBuildId();
  const started = await ensureHost({ socket: hostSocket, checkout: checkoutRoot, buildId });
  // Only its being there is wanted: each connection to the server gets one of its own to the host.
  started.client.close();

  const hello = Buffer.from(
    JSON.stringify({
      protocol: PROTOCOL,
      buildId,
      root,
      cliDir,
      api: apiSocket,
      ...(options.name === undefined ? {} : { name: options.name }),
    }),
  ).toString("base64url");
  const endpoint = (channel: string): string => {
    const url = new URL("/api/workers/connect", options.url);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    url.searchParams.set("channel", channel);
    url.searchParams.set("hello", hello);
    return url.toString();
  };

  let closing = false;
  let refuse: (refusal: Refusal) => void = () => undefined;
  const refused = new Promise<Refusal>((resolve) => (refuse = resolve));
  const open = new Set<WebSocket>();
  const timers = new Set<ReturnType<typeof setTimeout>>();

  /** Keep one connection of a kind up: dial, hand it to `use`, and dial again when it ends. */
  const keep = (channel: string, use: (socket: WebSocket) => void): void => {
    let wait = 250;
    const dial = (): void => {
      if (closing) return;
      const socket = new WebSocket(endpoint(channel), {
        headers: { authorization: `Bearer ${options.token}` },
        perMessageDeflate: false,
      });
      open.add(socket);
      let final = false;
      socket.on("unexpected-response", (_request, response) => {
        let body = "";
        response.on("data", (chunk: Buffer) => (body += chunk.toString("utf8")));
        response.on("end", () => {
          const status = response.statusCode ?? 0;
          const said = `the server answered ${status}${body.trim() === "" ? "" : `: ${body.trim()}`}`;
          if (FINAL.has(status)) {
            final = true;
            // Not this server's worker any more: the logins it was given are not kept.
            if (status !== 409) rmSync(agentStateRoot(root), { recursive: true, force: true });
            refuse({
              reason:
                status === 409
                  ? said
                  : `${said}. This machine's pairing is not accepted: add it again on that server's Machines page.`,
              removed: status === 401,
            });
          } else log(`${channel}: ${said}`);
          socket.terminate();
        });
      });
      socket.on("open", () => {
        wait = 250;
        log(`${channel}: connected`);
        use(socket);
      });
      socket.on("error", () => undefined);
      socket.on("close", () => {
        open.delete(socket);
        if (closing || final) return;
        const timer = setTimeout(() => {
          timers.delete(timer);
          dial();
        }, wait);
        timers.add(timer);
        wait = Math.min(wait * 2, options.maxBackoffMs ?? 30_000);
      });
    };
    dial();
  };

  // The host's protocol, as bytes, after this process has said hello to its own host.
  keep("sessions", (socket) => {
    const host = connect(hostSocket);
    let welcomed = false;
    let before = "";
    const end = (): void => {
      host.destroy();
      socket.close();
    };
    // Written before anything of the server's can be: a write is queued until the socket is
    // connected, in order, and the host hears nobody who has not said hello first.
    host.write(
      `${JSON.stringify({ type: "hello", token: readFileSync(`${hostSocket}.token`, "utf8").trim() })}\n`,
    );
    let waiting = false;
    host.on("data", (chunk: Buffer) => {
      if (!welcomed) {
        before += chunk.toString("utf8");
        const newline = before.indexOf("\n");
        if (newline === -1) return;
        const reply = JSON.parse(before.slice(0, newline)) as { type?: string };
        if (reply.type !== "welcome") {
          log("sessions: this machine's host refused the connection");
          return end();
        }
        welcomed = true;
        const rest = before.slice(newline + 1);
        if (rest !== "") socket.send(Buffer.from(rest, "utf8"));
        return;
      }
      socket.send(chunk);
      // A server that reads slower than a session prints is waited for, not buffered without end.
      if (socket.bufferedAmount > HIGH_WATER_BYTES && !waiting) {
        waiting = true;
        host.pause();
        const resume = setInterval(() => {
          if (socket.bufferedAmount > HIGH_WATER_BYTES && socket.readyState === WebSocket.OPEN) return;
          clearInterval(resume);
          waiting = false;
          host.resume();
        }, 10);
      }
    });
    host.on("error", end);
    host.on("close", end);
    socket.on("message", (data: Buffer) => {
      if (!host.destroyed) host.write(data);
    });
    socket.on("close", () => host.destroy());
  });

  // Everything else: the server's requests, and this machine's sessions calling the API.
  let files: RpcPeer | undefined;
  keep("files", (socket) => {
    const transport: FrameTransport = {
      send: (frame) => {
        if (socket.readyState === WebSocket.OPEN) socket.send(frame);
      },
      drained: async () => {
        while (socket.readyState === WebSocket.OPEN && socket.bufferedAmount > HIGH_WATER_BYTES)
          await new Promise((resolve) => setTimeout(resolve, 5));
      },
      onFrame: (listener) => {
        socket.on("message", (data: Buffer, isBinary: boolean) =>
          listener(isBinary ? new Uint8Array(data) : data.toString("utf8")),
        );
      },
      onClose: (listener) => {
        socket.on("close", listener);
      },
      close: () => socket.close(),
    };
    const peer = rpcPeer(transport, {
      ...workerService(root),
      // This machine's pools are its own, whoever runs something in them.
      pools: (params) => sharePools(servedHolder(options.stateDir), poolsAskedFrom(params)),
    });
    files = peer;
    socket.on("close", () => {
      if (files === peer) files = undefined;
    });
  });

  rmSync(apiSocket, { force: true });
  const api: Server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    let size = 0;
    request.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size <= API_BODY_LIMIT) chunks.push(chunk);
    });
    request.on("end", () => {
      if (size > API_BODY_LIMIT) {
        response.writeHead(413, { "content-type": "application/json" });
        response.end(JSON.stringify({ error: "that request is too large to send through a worker" }));
        return;
      }
      const peer = files;
      if (peer === undefined || peer.isClosed()) {
        response.writeHead(503, { "content-type": "application/json" });
        response.end(JSON.stringify({ error: "this worker is not connected to its server now" }));
        return;
      }
      const headers = Object.fromEntries(
        Object.entries(request.headers).filter(
          (entry): entry is [string, string] => typeof entry[1] === "string",
        ),
      );
      peer
        .call("api", {
          method: request.method ?? "GET",
          path: request.url ?? "/",
          headers,
          body: Buffer.concat(chunks).toString("base64"),
        })
        .then((answer) => {
          const said = answer as { status: number; headers: Record<string, string>; body: string };
          response.writeHead(said.status, said.headers);
          response.end(Buffer.from(said.body, "base64"));
        })
        .catch((error: unknown) => {
          response.writeHead(502, { "content-type": "application/json" });
          response.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
        });
    });
  });
  api.on("error", (error) => log(`api socket: ${error.message}`));
  await new Promise<void>((resolve) => api.listen(apiSocket, resolve));
  chmodSync(apiSocket, 0o600);

  return {
    refused,
    close: async () => {
      closing = true;
      for (const timer of timers) clearTimeout(timer);
      for (const socket of open) socket.terminate();
      await new Promise<void>((resolve) => api.close(() => resolve()));
      rmSync(apiSocket, { force: true });
    },
  };
};
