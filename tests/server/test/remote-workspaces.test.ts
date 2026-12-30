/** A workspace of another machine: pairing with it, everything a client asks of it through this server,
 * and what a client sees when it goes away and comes back. */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { chmod } from "node:fs/promises";
import { join } from "node:path";
import { until, waitFor } from "@corvi/test-support/wait";
import { apiOf } from "../src/api.ts";
import type { EventStream, ServerEvent } from "../src/events.ts";
import { bearer, pairDevice, reservePort, secondServer, upgradeStatus } from "../src/machines.ts";
import { openSocket } from "../src/sockets.ts";
import { suite } from "../src/suite.ts";
import { shellEnv, view, windowsOf } from "../src/terminals.ts";

const PATIENCE = 2500;
/** What it answers to a request that waits. */
const PARKED = { status: "timeout", outcomes: [] };

const there = secondServer(
  "suite-remote-there",
  {
    workspaces: [
      { id: "work", name: "Work" },
      { id: "side", name: "Side" },
    ],
  },
  shellEnv,
);
// How long this server waits for another one: short, for the ones here that never answer.
const env = {
  CORVI_GATEWAY_READ_HEADERS_MS: `${PATIENCE}`,
  CORVI_GATEWAY_UPGRADE_HANDSHAKE_MS: `${PATIENCE}`,
  CORVI_REMOTE_CONNECT_MS: `${PATIENCE}`,
  CORVI_REMOTE_FIRST_SIGNAL_MS: `${PATIENCE}`,
};
const corvi = suite("suite-remote-here", { env });
const { api } = corvi;
let token = "";

type Remote = { url: string; workspace: string; token?: string };
/** Have these remote workspaces, beside the one of this server. */
const connect = async (remotes: Record<string, Remote>): Promise<void> => {
  const workspaces = Object.entries(remotes).map(([id, remote]) => ({ id, name: id, remote }));
  const saved = await api.put("/api/settings", { workspaces: [{ id: "home", name: "Home" }, ...workspaces] });
  expect(saved.status).toBe(200);
};
const far = (): Remote => ({ url: there.remoteUrl(), workspace: "work", token });

type Status = { _tag: string; reason?: { _tag: string } };
type Availability = { source: string; status: Status; generation: string; revision: number };
const availabilityOf = async (source = "far"): Promise<Availability | undefined> =>
  (await api.get("/api/remotes/availability")).body.availability.find(
    (one: Availability) => one.source === source,
  );
const state = async (source?: string): Promise<string | undefined> => {
  const status = (await availabilityOf(source))?.status;
  return status?.reason?._tag ?? status?._tag;
};
/** Wait for an event of the far server's, passed on by this one. */
const fromFar = (stream: EventStream, name: string, after: number): Promise<ServerEvent> =>
  stream.next(({ event, data }) => {
    if (event !== "source") return false;
    const envelope = JSON.parse(data) as { source: string; event: string };
    return envelope.source === "far" && envelope.event === name;
  }, after);

/** A server that is no Corvi, to see what is asked of it and to answer wrongly. */
const asked: { path: string; method: string; headers: Record<string, string>; body: string }[] = [];
const odd = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  idleTimeout: 0,
  fetch: async (request) => {
    const { pathname, search } = new URL(request.url);
    const never = (): Promise<Response> => new Promise<Response>(() => undefined);
    if (pathname === "/api/hang" || request.headers.has("upgrade")) return never();
    if (pathname === "/api/redirect" || pathname === "/moved/api/events")
      return new Response(null, { status: 302, headers: { location: "/api/elsewhere" } });
    if (pathname === "/late/api/events") return never();
    if (pathname === "/silent/api/events")
      return new Response(new ReadableStream({ pull: () => new Promise<void>(() => undefined) }), {
        headers: { "content-type": "text/event-stream" },
      });
    if (pathname === "/page/api/events") return new Response("<!doctype html>");
    if (pathname.endsWith("/subagents/await")) {
      // Longer than an ordinary read may take.
      await Bun.sleep(PATIENCE * 1.5);
      return Response.json(PARKED);
    }
    const body = await request.text();
    asked.push({
      path: pathname + search,
      method: request.method,
      headers: Object.fromEntries(request.headers),
      body,
    });
    return new Response("answered", {
      status: 418,
      headers: { "set-cookie": "corvi_device=theirs", "x-theirs": "yes" },
    });
  },
});
const oddUrl = `http://127.0.0.1:${odd.port}`;
afterAll(() => odd.stop(true));

beforeAll(async () => {
  await there.start();
  const program = join(there.root(), "data/corvi/voice/whisper-stream");
  // It says something at once, and at the end how much it heard.
  await Bun.write(
    program,
    `#!/bin/sh\necho '{"text":"first","done":false}'\necho "{\\"text\\":\\"$(wc -c | tr -d ' ')\\",\\"done\\":true}"\n`,
  );
  await chmod(program, 0o755);
  await Bun.write(join(there.root(), "data/corvi/voice/model.bin"), "a model");
}, 60_000);

test("pairing with another server redeems its code and names its workspaces", async () => {
  const { code } = (await there.api.post("/api/devices/pairing-codes")).body;
  const url = `${there.remoteUrl()}/`;
  const paired = await api.post("/api/workspaces/pair-remote", { url, code, name: "Desk" });
  expect(paired.status).toBe(201);
  expect(paired.headers.get("cache-control")).toBe("no-store");
  expect(paired.body.workspaces).toEqual([
    { id: "work", name: "Work" },
    { id: "side", name: "Side" },
  ]);
  const { devices } = (await there.api.get("/api/devices")).body;
  expect(devices).toContainEqual(expect.objectContaining({ id: paired.body.device.id, name: "Desk" }));
  token = paired.body.token;
  // It is the client's to save: this server wrote nothing yet.
  expect(await corvi.file("config.json")).not.toContain(token);

  const again = await api.post("/api/workspaces/pair-remote", { url, code });
  expect(again.status).toBe(400);
  const refused = [
    { url: "file:///etc/passwd", code },
    { url: "not a url", code },
    { url: `http://127.0.0.1:${await reservePort()}`, code },
    { url: oddUrl, code },
    { url },
  ];
  for (const body of refused)
    expect([body.url, (await api.post("/api/workspaces/pair-remote", body)).status]).toEqual([body.url, 400]);
});

test("a remote workspace becomes available, and every client hears it", async () => {
  const stream = await corvi.events();
  expect((await api.get("/api/remotes/availability")).body.availability).toEqual([]);
  await connect({ far: far() });
  const heard = await stream.next(
    ({ event, data }) => event === "availability" && data.includes('"_tag":"available"'),
  );
  expect(JSON.parse(heard.data)).toEqual({
    instance: expect.any(String),
    revision: expect.any(Number),
    availability: [
      {
        source: "far",
        status: { _tag: "available" },
        generation: expect.any(String),
        revision: expect.any(Number),
      },
    ],
  });
  expect((await api.get("/api/remotes/availability")).body).toEqual(JSON.parse(heard.data));
  expect(heard.data).not.toContain(token);
});

test("a client asks everything of it through this server", async () => {
  const made = await api.post("/remote/far/api/changes", { id: "FAR-1", title: "Far", state: "Ideation" });
  expect(made.status).toBe(201);
  expect((await there.api.get("/api/changes/FAR-1")).body.title).toBe("Far");
  expect((await api.get("/api/changes/FAR-1")).status).toBe(404);
  expect((await api.patch("/remote/far/api/changes/FAR-1", { title: "Renamed" })).body.title).toBe("Renamed");
  const listed = await api.get("/remote/far/api/changes?workspace=work");
  expect(listed.text).toContain("FAR-1");
  // Its refusals are its own.
  expect((await api.get("/remote/far/api/changes/NOTHING")).status).toBe(404);
  expect((await api.post("/remote/far/api/changes", "{")).status).toBe(400);
  expect((await api.delete("/remote/far/api/identity")).status).toBe(405);

  // Files and configuration of the far machine are written there.
  const root = { _tag: "workspace", workspace: "work" };
  const file = "prompts/brief.prompt.md";
  const content = "---\nlabel: Brief\n---\nHi.\n";
  expect((await api.post("/remote/far/api/files/create", { root, file, content })).status).toBe(200);
  expect(await Bun.file(join(there.root(), "workspaces/work", file)).text()).toBe(content);
  expect(existsSync(join(corvi.root(), "workspaces/work"))).toBe(false);
  const { files } = (await api.get("/remote/far/api/config/index?root=workspace&workspace=work")).body;
  expect(files).toContainEqual(expect.objectContaining({ path: file, label: "Brief" }));
});

test("a project there is closed through this server, on the one that hosts it", async () => {
  const made = await api.post("/remote/far/api/projects?workspace=work", { title: "Afar" });
  expect(made.status).toBe(201);
  const path = "/api/projects/afar?workspace=work";
  expect((await api.patch(`/remote/far${path}`, { archived: true })).body.archived).toBe(true);
  expect((await there.api.get(path)).body.archived).toBe(true);
  expect(await Bun.file(join(there.root(), "config.json")).text()).toContain('"closedProjects"');
  expect(await corvi.file("config.json")).not.toContain("closedProjects");
  expect((await api.patch(`/remote/far${path}`, { archived: false })).status).toBe(200);
});

test("what happens there is heard here, under the name of its workspace", async () => {
  const stream = await corvi.events();
  await stream.next(({ event }) => event === "open");
  const before = stream.received.length;
  await there.api.post("/api/changes", { id: "FAR-2", state: "Ideation" });
  const { data } = await fromFar(stream, "changes", before);
  expect(JSON.parse(data)).toEqual({ source: "far", event: "changes", data: "" });
  // Its own stream can be followed too, as it comes.
  const own = await fetch(`${corvi.server().url}/remote/far/api/events`);
  expect(own.headers.get("content-type")).toStartWith("text/event-stream");
  const reader = own.body!.getReader();
  expect(new TextDecoder().decode((await reader.read()).value)).toStartWith("event: open\n");
  await reader.cancel();
});

test("a client that stops following is let go there as well", async () => {
  const listeners = async (): Promise<number> =>
    (await there.api.get("/api/events/listeners")).body.listeners;
  // This server's own.
  await until(listeners, 1);
  const stop = new AbortController();
  await fetch(`${corvi.server().url}/remote/far/api/events`, { signal: stop.signal });
  await until(listeners, 2);
  stop.abort();
  await until(listeners, 1);
});

test("a socket goes through whole: the first word, bytes and text both ways, and the end", async () => {
  const path = "/remote/far/api/voice/socket";
  const socket = await openSocket(corvi.server().url, path);
  await socket.until("the first words", ({ received }) => received.length > 0);
  expect(JSON.parse(socket.text())).toEqual({ text: "first", done: false });
  socket.send(new Uint8Array(70_000));
  socket.send(new Uint8Array(5));
  socket.send("stop");
  await socket.closed;
  expect(JSON.parse(socket.received.at(-1) as string)).toEqual({ text: "70005", done: true });
  expect(await upgradeStatus(corvi.server().url, path, { Origin: "https://example.com" })).toBe(403);
  expect(await upgradeStatus(corvi.server().url, "/remote/nobody/api/voice/socket")).toBe(404);
});

test("a terminal there is watched and typed in through this server", async () => {
  await windowsOf(there.api, "changes/FAR-1").open();
  const path = "/remote/far/api/changes/FAR-1/terminal/socket";
  // Its size goes along in the query.
  const socket = await openSocket(corvi.server().url, `${path}?cols=91&rows=17`);
  await socket.until("the first frame", ({ received }) => received.length > 0);
  expect(JSON.parse(socket.received[0] as string)).toMatchObject({ type: "snapshot" });
  const bytes = new TextEncoder();
  const says = (keys: string, answer: string): Promise<void> => {
    socket.send(bytes.encode(`${keys}\r`));
    return socket.until(answer, ({ text }) => text().includes(answer));
  };
  await says("echo size $(stty size)", "size 17 91");
  // Keys are bytes, also those that are no text by themselves.
  const [first, ...rest] = bytes.encode("é");
  socket.send(bytes.encode("printf '<%s>\\n' "));
  socket.send(new Uint8Array([first!]));
  socket.send(new Uint8Array(rest));
  await says("", "<é>");
  expect(socket.received.slice(1).some((data) => typeof data !== "string")).toBe(true);
  // A frame of text is a word to the server, not something typed.
  socket.send(JSON.stringify({ type: "resize", cols: 102, rows: 31 }));
  await says("echo now $(stty size)", "now 31 102");
  expect(socket.text()).not.toContain("resize");

  // Someone else opens it there: this one is told, in words.
  const other = await view(there.server().url, "changes/FAR-1");
  await socket.until("the word", ({ text }) => text().includes('"type":"detached"'));
  other.close();
  // A socket the far server refuses is told as its failure, whatever its reason.
  const nothing = "/remote/far/api/changes/NOTHING/terminal/socket";
  expect(await upgradeStatus(corvi.server().url, nothing)).toBe(502);
});

test("only a remote workspace is reached that way", async () => {
  for (const source of ["home", "nobody", "FAR", "far%2F.."])
    expect([source, (await api.get(`/remote/${source}/api/identity`)).status]).toEqual([source, 404]);
  const elsewhere = { headers: { origin: "https://example.com" } };
  expect((await api.get("/remote/far/api/identity", elsewhere)).status).toBe(403);
});

test("the other server gets its own token, and nothing of the client's", async () => {
  await connect({ far: far(), odd: { url: `${oddUrl}/`, workspace: "x", token: "odd-token" } });
  asked.length = 0;
  const answer = await api.ask("PUT", "/remote/odd/api/some/path?a=1&b=%2F", {
    body: "a body",
    headers: {
      authorization: "Bearer the-client's",
      cookie: "corvi_device=the-client's",
      origin: corvi.server().url,
      referer: `${corvi.server().url}/`,
      "sec-fetch-site": "same-origin",
      "x-mine": "kept",
    },
  });
  // Its answer comes back as it is, without its cookie.
  expect(answer).toMatchObject({ status: 418, text: "answered" });
  expect(answer.headers.get("x-theirs")).toBe("yes");
  expect(answer.headers.get("set-cookie")).toBeNull();
  const [seen] = asked.filter(({ method }) => method === "PUT");
  expect(seen).toMatchObject({ path: "/api/some/path?a=1&b=%2F", body: "a body" });
  expect(seen!.headers).toMatchObject({ authorization: "Bearer odd-token", "x-mine": "kept" });
  for (const name of ["cookie", "origin", "referer", "sec-fetch-site"])
    expect(seen!.headers).not.toHaveProperty(name);
  expect(seen!.headers.host).toBe(new URL(oddUrl).host);
});

test("one request arms this computer and others, and says how each of them stands", async () => {
  const none = { url: `http://127.0.0.1:${await reservePort()}`, workspace: "x" };
  await connect({ far: far(), none, odd: { url: oddUrl, workspace: "x" } });
  const phases = async (): Promise<string[]> =>
    Promise.all([api, there.api].map(async (one) => (await one.get("/api/power")).body.phase));
  const targets = ["none", "far", "", "odd", "nobody"];
  const armed = await api.post("/api/power/arm", { targets });
  expect(
    armed.body.results.map((one: { source: string; status: string }) => [one.source, one.status]),
  ).toEqual([
    ["none", "unreachable"],
    ["far", "armed"],
    ["", "armed"],
    ["odd", "refused"],
    ["nobody", "unsupported"],
  ]);
  for (const phase of await phases()) expect(phase).toBeOneOf(["armed", "counting-down"]);
  expect((await api.post("/api/power/disarm", { targets: ["far"] })).body).toEqual({
    results: [{ source: "far", status: "disarmed" }],
  });
  expect((await there.api.get("/api/power")).body.phase).toBe("disarmed");
  expect((await phases())[0]).not.toBe("disarmed");
  await api.post("/api/power/disarm", { targets: [""] });
  expect(await phases()).toEqual(["disarmed", "disarmed"]);
});

test("a server that sends on, says nothing or is not there is not waited for", async () => {
  await connect({
    far: far(),
    odd: { url: oddUrl, workspace: "x", token: "odd-token" },
    none: { url: `http://127.0.0.1:${await reservePort()}`, workspace: "x" },
  });
  asked.length = 0;
  const own = corvi.server().url;
  const [sentOn, hanging, absent, hangingSocket, absentSocket, parked] = await Promise.all([
    api.get("/remote/odd/api/redirect"),
    api.get("/remote/odd/api/hang"),
    api.get("/remote/none/api/identity"),
    upgradeStatus(own, "/remote/odd/api/voice/socket"),
    upgradeStatus(own, "/remote/none/api/voice/socket"),
    api.get("/remote/odd/api/changes/X/subagents/await"),
  ]);
  expect(sentOn.status).toBe(502);
  expect(asked.map(({ path }) => path)).not.toContain("/api/elsewhere");
  expect(hanging.status).toBe(504);
  expect(absent.status).toBe(502);
  expect([hangingSocket, absentSocket]).toEqual([502, 502]);
  // A request that is meant to wait is given its time.
  expect(parked.body).toEqual(PARKED);
  // One that failed says nothing about another workspace.
  expect(await state("far")).toBe("available");
});

test("why a workspace is not available is told by its kind", async () => {
  const at = (path: string): Remote => ({ url: `${oddUrl}${path}`, workspace: "x", token: "odd-token" });
  await connect({
    far: far(),
    odd: at(""),
    moved: at("/moved"),
    page: at("/page"),
    late: at("/late"),
    silent: at("/silent"),
    none: { url: `http://127.0.0.1:${await reservePort()}`, workspace: "x" },
  });
  const kinds = {
    none: "refused",
    odd: "unreachable",
    moved: "configuration",
    page: "configuration",
    late: "unanswered",
    silent: "stalled",
    far: "available",
  };
  await Promise.all(Object.entries(kinds).map(([source, kind]) => until(() => state(source), kind)));
  expect((await api.get("/api/remotes/availability")).text).not.toContain("odd-token");
  await connect({ far: far() });
  expect(await availabilityOf("odd")).toBeUndefined();
});

test("another machine needs this server's token to reach a remote workspace, and gets no further with it", async () => {
  const port = await reservePort();
  const settings = (await api.get("/api/settings")).body.file;
  const saved = await api.put("/api/settings", { ...settings, remoteAccess: { enabled: true, port } });
  expect(saved.body.remoteAccessStatus.listening).toBe(true);
  const outside = apiOf(() => `http://127.0.0.1:${port}`);
  expect((await outside.get("/remote/far/api/identity")).status).toBe(401);
  // The far server's token is none here, and this server's none there.
  expect((await outside.get("/remote/far/api/identity", { headers: bearer(token) })).status).toBe(401);
  const mine = await pairDevice(api, "Phone");
  expect((await outside.get("/remote/far/api/identity", { headers: bearer(mine.token) })).status).toBe(200);
  const direct = apiOf(there.remoteUrl);
  expect((await direct.get("/api/identity", { headers: bearer(mine.token) })).status).toBe(401);
});

test("it is said when it goes away, and it is there again when it comes back", async () => {
  const stream = await corvi.events();
  await until(() => state(), "available");
  const { generation } = (await availabilityOf())!;
  const own = await openSocket(corvi.server().url, "/remote/far/api/voice/socket");
  let before = stream.received.length;
  await there.stop();
  await own.closed;
  await stream.next(({ event, data }) => event === "availability" && data.includes('"unavailable"'), before);
  await until(() => state(), "refused");
  expect((await api.get("/remote/far/api/identity")).status).toBe(502);
  expect((await api.post("/remote/far/api/changes", { id: "FAR-LOST" })).status).toBe(502);
  // This server itself goes on.
  expect((await api.get("/api/identity")).status).toBe(200);

  await there.start();
  const retried = await api.post("/api/remotes/far/availability/retry");
  expect(retried.status).toBe(200);
  expect(retried.body.availability[0].source).toBe("far");
  await until(() => state(), "available");
  // The same workspace still, for a client that remembers what it knew of it.
  expect((await availabilityOf())!.generation).toBe(generation);
  expect((await api.get("/remote/far/api/changes/FAR-1")).body.title).toBe("Renamed");
  // What was asked while it was away is not done afterwards.
  expect((await there.api.get("/api/changes/FAR-LOST")).status).toBe(404);
  before = stream.received.length;
  await there.api.post("/api/changes", { id: "FAR-3", state: "Ideation" });
  await fromFar(stream, "changes", before);
  for (const source of ["home", "nobody"])
    expect((await api.post(`/api/remotes/${source}/availability/retry`)).status).toBe(404);
});

test("it comes back by itself too, and after a restart of this server", async () => {
  await there.stop();
  await until(() => state(), "refused");
  await there.start();
  await until(() => state(), "available");
  await corvi.restart();
  await until(() => state(), "available");
  expect((await api.get("/remote/far/api/changes/FAR-1")).status).toBe(200);
});

test("a revoked token is told from a server that is away", async () => {
  const { devices } = (await there.api.get("/api/devices")).body;
  const { id } = devices.find((device: { name: string }) => device.name === "Desk");
  const socket = await openSocket(corvi.server().url, "/remote/far/api/voice/socket");
  expect((await there.api.delete(`/api/devices/${id}`)).status).toBe(200);
  await socket.closed;
  expect((await api.get("/remote/far/api/identity")).status).toBe(401);
  await until(() => state(), "authentication");
  const before = (await availabilityOf())!;
  token = (await pairDevice(there.api, "Desk again")).token;
  await connect({ far: far() });
  await until(() => state(), "available");
  expect((await availabilityOf())!.generation).not.toBe(before.generation);
});

test("a workspace that is taken out of the settings is gone at once", async () => {
  await connect({});
  expect((await api.get("/api/remotes/availability")).body.availability).toEqual([]);
  expect((await api.get("/remote/far/api/identity")).status).toBe(404);
  await waitFor(
    "the far server to be let go",
    async () => (await there.api.get("/api/events/listeners")).body.listeners === 0,
  );
});
