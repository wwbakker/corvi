/** The computer the server runs on: powering it off, publishing it with Tailscale, telling a phone what
 * happened, listening to speech, and the installed apps. Every program for that is a stand-in, and the
 * servers here cannot reach the real ones (`ownMachine`). */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { until, waitFor } from "@corvi/test-support/wait";
import { agentStandIn, openAgent } from "../src/agents.ts";
import type { Answer } from "../src/api.ts";
import {
  followNotices,
  type Message,
  ownMachine,
  powerOffCalls,
  powerOffDenied,
  reservePort,
  secondServer,
  upgradeStatus,
} from "../src/machines.ts";
import { standIn } from "../src/programs.ts";
import { openSocket, type Socket } from "../src/sockets.ts";
import { suite } from "../src/suite.ts";
import { serverDirectory } from "../src/under-test.ts";

const machine = ownMachine();
const corvi = suite("suite-machine", {
  config: { notifications: { "change.created": "silent", "change.cancelled": "toast" } },
  env: machine.env,
  before: async (root) => {
    await machine.here(root);
    await agentStandIn(root, "pi");
  },
});
const { api } = corvi;
/** Its countdown is over at once, and what it then runs is the stand-in. */
const hasty = secondServer("suite-machine-off", {}, { CORVI_POWER_COUNTDOWN_MS: "0" });
beforeAll(hasty.start, 60_000);

const linesOf = async (path: string): Promise<string[]> =>
  (await readFile(path, "utf8").catch(() => "")).split("\n").filter((line) => line !== "");
const arm = (targets: unknown = [""]): Promise<Answer> => api.post("/api/power/arm", { targets });
const disarm = (): Promise<Answer> => api.post("/api/power/disarm", { targets: [""] });
const phase = async (): Promise<string> => (await api.get("/api/power")).body.phase;

test("an armed computer counts down while no agent works, and waits for one that does", async () => {
  expect((await api.get("/api/power")).body).toEqual({ phase: "disarmed", agents: [] });
  expect((await api.post("/api/changes", { id: "POWER", state: "Ideation" })).status).toBe(201);
  const agent = await openAgent(corvi.root(), api, "POWER", "builtin:pi");
  expect((await agent.report("working")).status).toBe(200);

  const stream = await corvi.events();
  expect((await arm()).body).toEqual({ results: [{ source: "", status: "armed" }] });
  await stream.next(({ event }) => event === "power");
  const waiting = (await api.get("/api/power")).body;
  expect(waiting).toEqual({ phase: "armed", agents: [{ label: expect.any(String), working: true }] });

  let heard = stream.received.length;
  await agent.report("waiting");
  await until(phase, "counting-down");
  await stream.next(({ event }) => event === "power", heard);
  const { deadline, agents } = (await api.get("/api/power")).body;
  const left = Date.parse(deadline) - Date.now();
  expect(left).toBeGreaterThan(30_000);
  expect(left).toBeLessThanOrEqual(60_000);
  expect(agents[0].working).toBe(false);

  await agent.report("working");
  await until(phase, "armed");
  expect((await api.get("/api/power")).body).not.toHaveProperty("deadline");
  await agent.report("waiting");
  await until(phase, "counting-down");

  heard = stream.received.length;
  expect((await disarm()).body).toEqual({ results: [{ source: "", status: "disarmed" }] });
  await stream.next(({ event }) => event === "power", heard);
  expect(await phase()).toBe("disarmed");
  expect(existsSync(powerOffCalls(corvi.root()))).toBe(false);
});

test("arming is for this run of the server, and names what it is for", async () => {
  for (const body of [{}, { targets: "" }, { targets: [1] }]) {
    expect((await api.post("/api/power/arm", body)).status).toBe(400);
    expect(await phase()).toBe("disarmed");
  }
  expect((await arm(["nobody"])).body.results).toEqual([
    { source: "nobody", status: "unsupported", detail: expect.any(String) },
  ]);
  expect(await phase()).toBe("disarmed");
  await arm();
  await corvi.restart();
  expect(await phase()).toBe("disarmed");
});

test("when the countdown is over the computer is powered off, once, and a refusal is told", async () => {
  const calls = (): Promise<string[]> => linesOf(powerOffCalls(hasty.root()));
  const command = process.platform === "linux" ? "systemctl poweroff" : "osascript -e tell application";
  const state = async (): Promise<object> => (await hasty.api.get("/api/power")).body;
  await Bun.write(powerOffDenied(hasty.root()), "");
  await hasty.api.post("/api/power/arm", { targets: [""] });
  await waitFor("the refusal", async () => "error" in (await state()));
  expect(await state()).toMatchObject({ phase: "disarmed", error: expect.stringContaining("Access denied") });
  expect(await calls()).toEqual([expect.stringContaining(command)]);

  await rm(powerOffDenied(hasty.root()));
  await hasty.api.post("/api/power/arm", { targets: [""] });
  await waitFor("the command", async () => (await calls()).length === 2);
  await until(state, { phase: "disarmed", agents: [] });
  expect(await calls()).toHaveLength(2);
});

const published = (): string => join(corvi.root(), "state/corvi/corvi-tailscale.json");
const serving = (port: number, path = "/"): object => ({
  Web: { "desk.tail1.ts.net:443": { Handlers: { [path]: { Proxy: `http://127.0.0.1:${port}` } } } },
});
const tailscaleCalls = async (): Promise<string[]> =>
  (await linesOf(join(corvi.root(), "tailscale.calls"))).filter((line) => !line.includes("status"));
const remoteAccess = async (settings: object): Promise<void> => {
  const { file } = (await api.get("/api/settings")).body;
  const saved = await api.put("/api/settings", { ...file, remoteAccess: settings });
  expect(saved.status).toBe(200);
};

test("without Tailscale, or while it is off, nothing is published", async () => {
  expect((await api.get("/api/tailscale")).body).toMatchObject({ available: false, running: false });
  expect((await api.post("/api/tailscale/publish")).status).toBe(400);

  // As the real one: what it serves is kept, also when nobody asks.
  const at = corvi.root();
  await standIn(
    at,
    "tailscale",
    `echo "$*" >> '${at}/tailscale.calls'
case "$*" in
  "status --json") cat '${at}/tailscale.json' ;;
  "serve status --json") cat '${at}/serve.json' ;;
  "serve --bg "*) printf '{"Web":{"desk.tail1.ts.net:443":{"Handlers":{"/":{"Proxy":"http://127.0.0.1:%s"}}}}}' "$3" > '${at}/serve.json' ;;
  "serve --https=443 off") echo '{}' > '${at}/serve.json' ;;
  *) echo "not expected: $*" >&2; exit 1 ;;
esac`,
  );
  await corvi.write("serve.json", {});
  await corvi.write("tailscale.json", { BackendState: "Stopped" });
  expect((await api.get("/api/tailscale")).body).toMatchObject({ available: true, running: false });
  expect((await api.post("/api/tailscale/publish")).status).toBe(400);

  await corvi.write("tailscale.json", { BackendState: "Running", Self: { DNSName: "desk.tail1.ts.net." } });
  expect((await api.get("/api/tailscale")).body).toEqual({
    available: true,
    running: true,
    dnsName: "desk.tail1.ts.net",
  });
  // Nothing listens for other machines yet.
  expect((await api.post("/api/tailscale/publish")).status).toBe(400);
  expect(await tailscaleCalls()).toEqual([]);
});

test("the port for other machines is published, follows its setting, and ends with it", async () => {
  const [first, second] = [await reservePort(), await reservePort()];
  await remoteAccess({ enabled: true, port: first });
  const url = "https://desk.tail1.ts.net/";
  expect((await api.post("/api/tailscale/publish")).body).toMatchObject({ publishedUrl: url });
  expect(await tailscaleCalls()).toEqual([`serve --bg ${first}`]);
  expect(JSON.parse(await readFile(published(), "utf8"))).toEqual({ port: first });
  expect((await stat(published())).mode & 0o777).toBe(0o600);
  // Asked again, there is nothing to do.
  expect((await api.post("/api/tailscale/publish")).status).toBe(200);
  expect(await tailscaleCalls()).toHaveLength(1);

  await corvi.restart();
  expect((await api.get("/api/tailscale")).body.publishedUrl).toBe(url);
  await remoteAccess({ enabled: true, port: second });
  await waitFor("the new port to be published", async () => (await tailscaleCalls()).length === 3);
  expect((await tailscaleCalls()).slice(1)).toEqual(["serve --https=443 off", `serve --bg ${second}`]);
  await until(async () => JSON.parse(await readFile(published(), "utf8").catch(() => "{}")).port, second);

  await remoteAccess({ enabled: false, port: second });
  await waitFor("it to be taken back", async () => (await tailscaleCalls()).length === 4);
  await waitFor("the record to go", () => Promise.resolve(!existsSync(published())));
  expect((await api.get("/api/tailscale")).body).not.toHaveProperty("publishedUrl");
});

test("what Tailscale serves for something else is left alone", async () => {
  const port = await reservePort();
  await remoteAccess({ enabled: true, port });
  const before = (await tailscaleCalls()).length;
  await corvi.write("serve.json", serving(8080));
  expect((await api.get("/api/tailscale")).body).toMatchObject({ blocked: "conflict" });
  expect((await api.post("/api/tailscale/publish")).status).toBe(400);
  // Theirs is not Corvi's to take away.
  expect((await api.post("/api/tailscale/unpublish")).status).toBe(200);

  await corvi.write("serve.json", {
    Web: {
      "desk.tail1.ts.net:443": {
        Handlers: { "/": { Proxy: `http://127.0.0.1:${port}` }, "/x": { Proxy: "http://127.0.0.1:8080" } },
      },
    },
  });
  expect((await api.get("/api/tailscale")).body).toMatchObject({ blocked: "mixed" });
  expect((await api.post("/api/tailscale/unpublish")).status).toBe(400);
  expect((await tailscaleCalls()).length).toBe(before);

  await corvi.write("serve.json", serving(port));
  expect((await api.post("/api/tailscale/unpublish")).body).not.toHaveProperty("publishedUrl");
  expect((await tailscaleCalls()).slice(before)).toEqual(["serve --https=443 off"]);
  await remoteAccess({ enabled: false, port });
});

const phones: { close: () => void }[] = [];
afterAll(() => phones.forEach(({ close }) => close()));
const phone = async (last?: string): Promise<readonly Message[]> => {
  const followed = await followNotices(corvi.server().url, last);
  phones.push(followed);
  return followed.messages;
};
/** The changes a phone was told about, in order. */
const told = (messages: readonly Message[]): string[] =>
  messages.filter(({ event }) => event === "notify").map(({ data }) => JSON.parse(data!).change);
const change = async (id: string): Promise<void> => {
  expect((await api.post("/api/changes", { id, state: "Ideation" })).status).toBe(201);
};
const use = async (using: boolean, page = "page"): Promise<void> => {
  expect((await api.post("/api/desk", { page, using })).body).toEqual({ ok: true });
};

test("a phone is told what happens, and after a lost connection what it missed", async () => {
  const messages = await phone();
  expect(messages.map(({ event }) => event)).toEqual(["open"]);
  await change("N-1");
  await waitFor("the notice", () => Promise.resolve(told(messages).includes("N-1")));
  expect(JSON.parse(messages.at(-1)!.data!)).toMatchObject({
    kind: "change.created",
    level: "silent",
    sound: false,
    label: expect.stringContaining("N-1"),
  });
  // What is set to show in the page only stays there.
  expect((await api.post("/api/changes/N-1/cancel", {})).status).toBe(200);
  await change("N-2");
  await waitFor("the next notice", () => Promise.resolve(told(messages).includes("N-2")));
  expect(told(messages)).toEqual(["N-1", "N-2"]);
  const { id } = messages.at(-1)!;
  phones.at(-1)!.close();

  const page = await corvi.events();
  await change("N-3");
  await change("N-4");
  await page.next(({ event, data }) => event === "notify" && data.includes("N-4"));
  // Missed ones come first, oldest first, and nothing twice.
  const back = await phone(id);
  expect(back.map(({ event }) => event)).toEqual(["notify", "notify", "open"]);
  expect(told(back)).toEqual(["N-3", "N-4"]);
  // One that was never here has missed nothing.
  expect(told(await phone())).toEqual([]);
  expect(told(await phone("nonsense"))).toEqual([]);
});

test("while someone is at Corvi its page tells it, and the phone stays quiet", async () => {
  const messages = await phone();
  const page = await corvi.events();
  await use(true);
  await change("DESK-1");
  await page.next(({ event, data }) => event === "notify" && data.includes("DESK-1"));
  // Another window of theirs says nothing about this one.
  await use(false, "another");
  await change("DESK-2");
  await page.next(({ event, data }) => event === "notify" && data.includes("DESK-2"));
  await use(false);
  await change("DESK-3");
  await waitFor("the notice", () => Promise.resolve(told(messages).includes("DESK-3")));
  expect(told(messages)).toEqual(["DESK-3"]);
  // Seen at the desk is seen, also for a phone that was away.
  expect(told(await phone(messages[0]!.id))).toEqual(["DESK-3"]);
  for (const body of [{}, { page: "x" }, { using: true }, { page: "x", using: "yes" }])
    expect((await api.post("/api/desk", body)).status).toBe(400);
});

const SPEECH = "/api/voice/socket";
/** Set the speech program up as this script. */
const speech = async (script: string): Promise<void> => {
  await standIn(corvi.root(), "whisper-stand-in", script);
  await corvi.write(
    "data/corvi/voice/whisper-stream",
    `#!/bin/sh\nexec '${corvi.root()}/bin/whisper-stand-in' "$@"\n`,
  );
  await chmod(join(corvi.root(), "data/corvi/voice/whisper-stream"), 0o755);
  await corvi.write("data/corvi/voice/model.bin", "a model");
};
const listen = (): Promise<Socket> => openSocket(corvi.server().url, SPEECH);
const said = (socket: Socket): unknown[] => socket.received.map((message) => JSON.parse(message as string));

test("speech is refused until it is set up, and then heard to its end", async () => {
  expect(await upgradeStatus(corvi.server().url, SPEECH)).toBe(409);
  await speech(`echo '{"text":"so far","done":false}'
echo "{\\"text\\":\\"$(wc -c | tr -d ' ') bytes with $(cat "$1")\\",\\"done\\":true}"`);
  const socket = await listen();
  await socket.until("the first words", ({ received }) => received.length > 0);
  for (let part = 0; part < 4; part++) socket.send(new Uint8Array(16_000));
  socket.send("stop");
  await socket.closed;
  expect(said(socket)).toEqual([
    { text: "so far", done: false },
    { text: "64000 bytes with a model", done: true },
  ]);
  expect((await api.get(SPEECH)).status).toBe(400);
});

test("a speech program that fails says why", async () => {
  await speech(`echo "loading" >&2; echo "no such model" >&2; exit 3`);
  const socket = await listen();
  await socket.closed;
  expect(said(socket)).toEqual([{ error: expect.stringContaining("no such model") }]);
});

test("one recording at a time, and its program ends with it", async () => {
  await speech(`echo $$ >> '${corvi.root()}/speech.pids'; exec sleep 600`);
  const pids = (): Promise<string[]> => linesOf(join(corvi.root(), "speech.pids"));
  const runs = async (at: number): Promise<number> => {
    await waitFor("the program to start", async () => (await pids()).length > at);
    return Number((await pids())[at]);
  };
  const ended = (pid: number): Promise<void> =>
    waitFor("the program to end", () => {
      try {
        process.kill(pid, 0);
        return Promise.resolve(false);
      } catch {
        return Promise.resolve(true);
      }
    });
  const first = await listen();
  const firstRun = await runs(0);
  const second = await listen();
  await first.closed;
  expect(said(first)).toEqual([{ error: expect.any(String) }]);
  await ended(firstRun);
  const secondRun = await runs(1);
  second.close();
  await ended(secondRun);
});

test("a server that is not the installed app has no update, and runs none", async () => {
  const status = (await api.get("/api/app/update")).body;
  expect(status).toMatchObject({ eligible: false, behind: 0, commits: [], progress: null });
  expect(status.reason).toBeString();
  expect((await api.post("/api/app/update/check")).body).toMatchObject({ eligible: false });
  expect((await api.post("/api/app/update")).status).toBe(400);
  expect((await api.post("/api/app/update/install", { path: corvi.root() })).status).toBe(400);
  expect((await api.post("/api/app/update/install", {})).status).toBe(400);
  expect((await api.get("/api/app/update")).body.progress).toBeNull();
  // Nor does it build an app for a phone on a cable.
  expect((await api.get("/api/android-app/phones")).body).toEqual({
    available: false,
    phones: [],
    install: null,
  });
  expect((await api.post("/api/android-app/install", { serial: "x" })).status).toBe(400);
});

test("a phone is offered the Android app that was built from this server's sources", async () => {
  const nothing = async (): Promise<void> => {
    expect((await api.get("/api/android-app")).body).toEqual({ offer: null });
    expect((await api.get("/api/android-app/file")).status).toBe(404);
  };
  await nothing();
  const bytes = "the app";
  const app = { id: "abc", sha256: createHash("sha256").update(bytes).digest("hex"), size: bytes.length };
  const offer = { ...app, root: serverDirectory, builtAt: "2026-01-01T00:00:00.000Z" };
  await corvi.write("data/corvi/android/corvi.apk", bytes);
  await corvi.write("data/corvi/android/offer.json", { ...offer, root: "/another/checkout" });
  await nothing();
  await corvi.write("data/corvi/android/offer.json", offer);
  expect((await api.get("/api/android-app")).body).toEqual({ offer: app });
  const file = await api.get("/api/android-app/file");
  expect(file.text).toBe(bytes);
  expect(file.headers.get("content-type")).toBe("application/vnd.android.package-archive");
  expect(file.headers.get("content-length")).toBe(String(bytes.length));
});
