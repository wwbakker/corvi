/**
 * The ways an upgraded socket fails under the server, each run on Node (`./on-node.mts` says why):
 * `node socket-failures.mts <scenario>`. The bridge scenarios run the gateway's own bridge to a
 * remote that keeps sending, so a write is under way when a side goes.
 */
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo, Socket } from "node:net";
import { WebSocketServer, type WebSocket } from "ws";

import { serve, type Server, type Serving } from "../../src/capabilities/serve.ts";
import { bridgeUpgrade, gatewaySockets } from "../../src/gateway/server/index.ts";
import { askForSocket, onNode } from "./on-node.mts";

type Step = (what: string) => void;

const malformedFrame = async (step: Step): Promise<Serving> => {
  const closed = Promise.withResolvers<void>();
  const server = await serve({
    port: 0,
    routes: {
      "/socket": (request: Request, srv: Server) =>
        srv.upgrade(request, { data: {} }) ? undefined : new Response("no", { status: 400 }),
      "/ping": () => new Response("pong"),
    },
    websocket: { close: () => closed.resolve() },
  } as never);
  const client = askForSocket(server.port, "/socket", { key: true });
  step("waiting for the handshake");
  await once(client, "data");
  // Reserved bits set: no WebSocket frame starts so.
  client.write(Buffer.from([0xff, 0x00]));
  step("waiting for the server to close the socket");
  await closed.promise;
  client.destroy();
  return server;
};

/** A server that bridges `/bridge` to a remote that keeps sending once a client is there. */
const bridged = async (): Promise<{
  readonly server: Serving;
  /** The remote's end of the bridge: its WebSocket, and the connection under it. */
  readonly remote: Promise<{ readonly ws: WebSocket; readonly raw: Socket }>;
}> => {
  const remote = Promise.withResolvers<{ ws: WebSocket; raw: Socket }>();
  const http = createServer();
  const sockets = new WebSocketServer({ server: http });
  sockets.on("connection", (ws, request) => {
    const flood = setInterval(() => ws.send("x".repeat(64 * 1024)), 1);
    ws.on("close", () => clearInterval(flood));
    ws.on("error", () => undefined);
    remote.resolve({ ws, raw: request.socket });
  });
  http.listen(0, "127.0.0.1");
  await once(http, "listening");
  const baseUrl = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
  const server = await serve({
    port: 0,
    routes: {
      "/bridge": async (request: Request, srv: Server) =>
        (
          await bridgeUpgrade(request, srv, { baseUrl }, "socket", {
            readHeadersMs: 10_000,
            upgradeHandshakeMs: 10_000,
          })
        ).response,
      "/ping": () => new Response("pong"),
    },
    websocket: gatewaySockets,
  } as never);
  return { server, remote: remote.promise };
};

const clientReset = async (step: Step): Promise<Serving> => {
  const { server, remote } = await bridged();
  const client = askForSocket(server.port, "/bridge", { key: true });
  step("waiting for the bridge's first bytes");
  await once(client, "data");
  const { ws } = await remote;
  client.resetAndDestroy();
  step("waiting for the remote's side to close");
  await once(ws, "close");
  return server;
};

const remoteReset = async (step: Step): Promise<Serving> => {
  const { server, remote } = await bridged();
  const client = askForSocket(server.port, "/bridge", { key: true });
  step("waiting for the bridge's first bytes");
  await once(client, "data");
  client.resume();
  (await remote).raw.resetAndDestroy();
  // The bridge closes the client's side with a close frame, and a raw client answers none: it hangs
  // up when the remote's side is gone, as a page's socket would.
  step("waiting for the client to hear the close");
  const heard = Promise.withResolvers<void>();
  client.on("close", () => heard.resolve());
  client.on("data", (chunk: Buffer) => {
    if (chunk.includes(0x88)) heard.resolve();
  });
  await heard.promise;
  client.destroy();
  return server;
};

const badHandshake = async (step: Step): Promise<Serving> => {
  const { server, remote } = await bridged();
  const client = askForSocket(server.port, "/bridge", { key: false });
  client.resume();
  step("waiting for the remote's side of the bridge");
  const { ws } = await remote;
  step("waiting for that side to close");
  if (ws.readyState !== ws.CLOSED) await once(ws, "close");
  client.destroy();
  return server;
};

const scenarios: Readonly<Record<string, (step: Step) => Promise<Serving>>> = {
  "malformed-frame": malformedFrame,
  "client-reset": clientReset,
  "remote-reset": remoteReset,
  "bad-handshake": badHandshake,
};

const name = process.argv[2] ?? "";
const scenario = scenarios[name];
if (scenario === undefined) throw new Error(`no such scenario: ${name}`);
await onNode(name, scenario);
