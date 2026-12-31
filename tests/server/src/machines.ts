/** More than one machine: a server's port for other machines, the devices paired with it, a second
 * server, and requests that `fetch` would not send as they are. */
import { afterAll } from "bun:test";
import { realpath, rm, writeFile } from "node:fs/promises";
import { connect, createServer } from "node:net";
import { join } from "node:path";
import { budget, waitFor } from "@corvi/test-support/wait";
import { testTempDir } from "@corvi/test-support/temp";
import { type Api, apiOf, noteCall } from "./api.ts";
import { startServer, stopHost, stopper, type RunningServer } from "./suite.ts";

/** Below the range a system picks from for port 0, so that no other server gets it meanwhile. */
const FIRST_PORT = 20_000;
const PORTS = 60;
const reserved = new Set<number>();

const isFree = (port: number): Promise<boolean> =>
  new Promise((resolve) => {
    const probe = createServer();
    probe.once("error", () => resolve(false));
    probe.listen(port, "127.0.0.1", () => probe.close(() => resolve(true)));
  });

/** A port nothing listens on: a setting that names a port cannot say "any". */
export const reservePort = async (): Promise<number> => {
  for (let attempt = 0; attempt < 100; attempt++) {
    // Each file of the suite runs in a process of its own, so each has its own ports to pick from.
    const port = FIRST_PORT + (process.pid % 200) * PORTS + Math.floor(Math.random() * PORTS);
    if (reserved.has(port) || !(await isFree(port))) continue;
    reserved.add(port);
    return port;
  }
  throw new Error("no free port found");
};

export const bearer = (token: string): Record<string, string> => ({ authorization: `Bearer ${token}` });

export type Paired = { readonly id: string; readonly token: string };

/** Pair a device, through the server's own port. */
export const pairDevice = async (api: Api, name: string): Promise<Paired> => {
  const { code } = (await api.post("/api/devices/pairing-codes")).body;
  const redeemed = await api.post("/api/devices/pairing-codes/redeem", { code, name });
  if (redeemed.status !== 201) throw new Error(`pairing answered ${redeemed.status}: ${redeemed.text}`);
  return { id: redeemed.body.device.id, token: redeemed.body.token };
};

export type SecondServer = {
  readonly root: () => string;
  /** Its own port, which needs no token. */
  readonly api: Api;
  readonly server: () => RunningServer;
  /** Where other machines reach it: the same after a restart. */
  readonly remoteUrl: () => string;
  readonly start: () => Promise<void>;
  readonly stop: () => Promise<void>;
};

/** Another Corvi, with its port for other machines open; `start` it in `beforeAll`. */
export const secondServer = (
  label: string,
  config: object = {},
  env: Record<string, string> = {},
): SecondServer => {
  let root: string | undefined;
  let port = 0;
  let server: RunningServer | undefined;
  const servers = stopper();
  const rootNow = (): string => {
    if (root === undefined) throw new Error("the second server has not started");
    return root;
  };
  const serverNow = (): RunningServer => {
    if (server === undefined) throw new Error("the second server does not run");
    return server;
  };
  const stop = async (): Promise<void> => {
    await servers.stop(server);
    server = undefined;
  };
  afterAll(async () => {
    await stop();
    if (root !== undefined) {
      await stopHost(root);
      await rm(root, { recursive: true, force: true });
    }
    servers.tell();
  }, 60_000);
  return {
    root: rootNow,
    api: apiOf(() => serverNow().url),
    server: serverNow,
    remoteUrl: () => `http://127.0.0.1:${port}`,
    start: async () => {
      if (root === undefined) {
        root = await realpath(await testTempDir(label));
        port = await reservePort();
        await writeFile(
          join(root, "config.json"),
          JSON.stringify({ ...config, remoteAccess: { enabled: true, port } }),
        );
      }
      server = await startServer(root, env);
    },
    stop,
  };
};

/** Send these lines to a server as they are and answer everything it said until it closed. */
export const sendLines = (url: string, lines: readonly string[]): Promise<string> =>
  new Promise((resolve, reject) => {
    const [method = "", path = ""] = (lines[0] ?? "").split(" ");
    if (path.startsWith("/")) noteCall(method, path);
    const socket = connect(Number(new URL(url).port), "127.0.0.1");
    let answer = "";
    socket.setTimeout(budget(10_000), () => {
      socket.destroy();
      reject(new Error(`no end to the answer to ${lines[0]}: ${answer}`));
    });
    socket.on("data", (data) => (answer += data.toString()));
    // One that refuses may reset the connection after its answer.
    socket.on("error", () => undefined);
    socket.on("close", () => resolve(answer));
    socket.on("connect", () => socket.write(`${lines.join("\r\n")}\r\n\r\n`));
  });

/** The status a request for a WebSocket is answered with, when it is not let in. */
export const upgradeStatus = async (
  url: string,
  path: string,
  headers: Record<string, string> = {},
): Promise<number> => {
  const answer = await sendLines(url, [
    `GET ${path} HTTP/1.1`,
    `Host: ${new URL(url).host}`,
    "Connection: Upgrade",
    "Upgrade: websocket",
    "Sec-WebSocket-Version: 13",
    "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==",
    ...Object.entries(headers).map(([name, value]) => `${name}: ${value}`),
  ]);
  return Number(/^HTTP\/1\.1 (\d+)/.exec(answer)?.[1] ?? 0);
};

export type Message = { readonly id?: string; readonly event?: string; readonly data?: string };

/** Follow the notices as a phone does, which names the last message it had when it comes back. */
export const followNotices = async (
  url: string,
  last?: string,
): Promise<{ readonly messages: readonly Message[]; readonly close: () => void }> => {
  noteCall("GET", "/api/notices");
  const stop = new AbortController();
  const headers: Record<string, string> = last === undefined ? {} : { "last-event-id": last };
  const response = await fetch(`${url}/api/notices`, { signal: stop.signal, headers });
  if (response.status !== 200 || response.body === null) throw new Error(`notices: ${response.status}`);
  const messages: Message[] = [];
  void (async () => {
    const decoder = new TextDecoder();
    let rest = "";
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      const blocks = (rest + decoder.decode(chunk, { stream: true })).split("\n\n");
      rest = blocks.pop() ?? "";
      for (const block of blocks)
        messages.push(Object.fromEntries(block.split("\n").map((line) => line.split(/: ?(.*)/s, 2))));
    }
  })().catch(() => undefined);
  await waitFor("the notices to open", () => Promise.resolve(messages.some(({ event }) => event === "open")));
  return { messages, close: () => stop.abort() };
};
