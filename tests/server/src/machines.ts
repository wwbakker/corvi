/** More than one machine: a server's port for other machines, the devices paired with it, a second
 * server, and requests that `fetch` would not send as they are. */
import { afterAll } from "bun:test";
import { mkdir, readdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { connect, createServer } from "node:net";
import { delimiter, join } from "node:path";
import { budget, waitFor } from "@corvi/test-support/wait";
import { testTempDir } from "@corvi/test-support/temp";
import { type Api, apiOf, noteCall } from "./api.ts";
import { standIn } from "./programs.ts";
import { startServer, stopHost, type RunningServer } from "./suite.ts";

/** Below the range a system picks from for port 0, so that no other server gets it meanwhile. */
const FIRST_PORT = 20_000;
const LAST_PORT = 32_000;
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
    const port = FIRST_PORT + Math.floor(Math.random() * (LAST_PORT - FIRST_PORT));
    if (reserved.has(port) || !(await isFree(port))) continue;
    reserved.add(port);
    return port;
  }
  throw new Error("no free port found");
};

/** Programs that change this computer or start a real agent: a server here does not have them, unless as
 * a stand-in. */
const OUT_OF_REACH = new Set([
  ...["systemctl", "loginctl", "poweroff", "shutdown", "halt", "reboot", "osascript", "tailscale"],
  ...["pi", "claude", "opencode", "agy"],
]);

/** A folder with every program of this computer's PATH but those. */
const harmlessPrograms = async (root: string): Promise<string> => {
  const folder = join(root, "programs");
  await mkdir(folder, { recursive: true });
  const linked = new Set(OUT_OF_REACH);
  for (const from of (process.env.PATH ?? "").split(delimiter).filter((entry) => entry.startsWith("/")))
    for (const name of await readdir(from).catch((): string[] => [])) {
      if (linked.has(name)) continue;
      linked.add(name);
      await symlink(join(from, name), join(folder, name));
    }
  return folder;
};

/** Where the stand-ins for the commands that power a computer off note each call. */
export const powerOffCalls = (root: string): string => join(root, "power-off.calls");
/** While this file is there, those commands fail. */
export const powerOffDenied = (root: string): string => join(root, "power-off.denied");

/** Make sure that a server with this environment cannot power off the computer the suite runs on: the
 * commands for it are stand-ins, the real ones are not on its PATH, and one that is found in another way
 * has no system to talk to. */
const cannotPowerOff = async (root: string, env: Record<string, string>): Promise<void> => {
  for (const name of ["systemctl", "osascript"])
    await standIn(
      root,
      name,
      `echo "${name} $*" >> '${powerOffCalls(root)}'
[ ! -e '${powerOffDenied(root)}' ] || { echo "Access denied" >&2; exit 1; }`,
    );
  env.PATH = [join(root, "bin"), await harmlessPrograms(root)].join(delimiter);
  env.DBUS_SYSTEM_BUS_ADDRESS = "unix:path=/nonexistent";
  for (const name of ["systemctl", "osascript"]) {
    const found = Bun.which(name, { PATH: env.PATH });
    if (found !== join(root, "bin", name)) throw new Error(`${name} would be ${found}`);
  }
};

/** The environment of a server that has a machine of its own, as far as it can tell: its data (the speech
 * program, the Android app) is in its folder, also when whoever runs the suite has `XDG_DATA_HOME` set, it
 * is not the installed app, and it cannot power anything off or publish it. `here` fills it in, before the
 * server starts. */
export const ownMachine = (
  more: Record<string, string> = {},
): { readonly env: Record<string, string>; readonly here: (root: string) => Promise<void> } => {
  const env: Record<string, string> = { CORVI_APP_KIND: "", ...more };
  return {
    env,
    here: async (root) => {
      env.XDG_DATA_HOME = join(root, "data");
      env.XDG_CONFIG_HOME = join(root, "home", ".config");
      await cannotPowerOff(root, env);
    },
  };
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
  const machine = ownMachine(env);
  const rootNow = (): string => {
    if (root === undefined) throw new Error("the second server has not started");
    return root;
  };
  const serverNow = (): RunningServer => {
    if (server === undefined) throw new Error("the second server does not run");
    return server;
  };
  const stop = async (): Promise<void> => {
    await server?.stop();
    server = undefined;
  };
  afterAll(async () => {
    await stop();
    if (root === undefined) return;
    await stopHost(root);
    await rm(root, { recursive: true, force: true });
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
        await machine.here(root);
        await writeFile(
          join(root, "config.json"),
          JSON.stringify({ ...config, remoteAccess: { enabled: true, port } }),
        );
      }
      server = await startServer(root, machine.env);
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
