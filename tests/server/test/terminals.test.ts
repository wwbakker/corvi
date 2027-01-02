/** Terminals: the windows of a change and of a project, what a viewer of one gets, and what outlives
 * the server. */
import { afterEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { pidAlive } from "@corvi/test-support/temp";
import { until, waitFor } from "@corvi/test-support/wait";
import type { Answer } from "../src/api.ts";
import { corviIn } from "../src/cli.ts";
import { suite } from "../src/suite.ts";
import {
  type Frame,
  reporterIn,
  shellEnv,
  standInAgents,
  view,
  type Viewer,
  type Window,
  type Windows,
  windowsOf,
} from "../src/terminals.ts";

const corvi = suite("suite-terminals", {
  // As when Corvi itself was started from a pane of tmux and from an agent.
  env: { ...shellEnv, TMUX: "/tmp/tmux", TMUX_PANE: "%1", OPENCODE_SESSION_ID: "ses_1" },
  before: standInAgents,
  config: {
    workspaces: [
      { id: "main", name: "Main", settings: { extensions: ["review"] } },
      { id: "bare", name: "Bare", settings: { extensions: [] } },
    ],
  },
});
const { api } = corvi;
const cli = corviIn(corvi.root);

const viewers: Viewer[] = [];
afterEach(() => {
  for (const viewer of viewers.splice(0)) viewer.close();
});
const open = async (owner: string, query: Parameters<typeof view>[2] = {}): Promise<Viewer> => {
  const viewer = await view(corvi.server().url, owner, query);
  viewers.push(viewer);
  return viewer;
};

/** A change of the test's own, and its windows. */
const change = async (
  id: string,
  extra: object = {},
): Promise<Windows & { readonly owner: string; readonly dir: string }> => {
  const made = await api.post("/api/changes", { id, ...extra });
  expect(made.status).toBe(201);
  return { ...windowsOf(api, `changes/${id}`), owner: `changes/${id}`, dir: made.body.changeDir as string };
};

/** The environment a pane's shell has, by asking `env` in it. */
const environmentOf = async (viewer: Viewer, name: string): Promise<Record<string, string>> => {
  const file = join(corvi.root(), `${name}.env`);
  viewer.type(`env -0 > ${file}.part && mv ${file}.part ${file}\r`);
  await waitFor("the pane's environment", () => Promise.resolve(existsSync(file)));
  const entries = (await readFile(file, "utf8")).split("\0").filter((entry) => entry !== "");
  return Object.fromEntries(
    entries.map((entry) => [entry.slice(0, entry.indexOf("=")), entry.slice(entry.indexOf("=") + 1)]),
  );
};

/** What a viewer was told that makes it stay away. Without any it connects again by itself. */
const lastWords = (viewer: Viewer): readonly Frame[] => viewer.frames().filter(({ type }) => type === "exit");

const ids = (windows: readonly Window[]): string[] => windows.map((window) => window.id);
const statusOf = (window: Window | undefined): object => ({
  working: window?.working,
  attention: window?.attention,
  reason: window?.attentionReason,
});

test("no terminal runs before one is opened", async () => {
  expect((await api.get("/api/terminals/host")).body).toEqual({ running: false, identity: null, stale: [] });
  const { list } = await change("NONE");
  expect(await list()).toEqual([]);
  expect((await api.get("/api/terminals")).body).toEqual({ NONE: [] });
  expect((await api.get("/api/changes/NONE/terminal")).body).toEqual({
    url: "/api/changes/NONE/terminal/socket",
  });
  expect((await api.get("/api/changes/NONE/terminal/screen")).status).toBe(404);
  await expect(open("changes/NONE")).rejects.toThrow("refused");
});

test("a window opens in the change's folder, first in the row, and is the active one", async () => {
  const { act, list, open: openWindow, dir } = await change("ROW");
  const first = await openWindow();
  expect(first).toMatchObject({
    index: 0,
    active: true,
    agent: false,
    working: false,
    attention: false,
    icon: "terminal",
    activePane: first.id,
    panes: [first.id],
  });
  await until(async () => (await list())[0]?.cwd, dir);
  const second = await openWindow();
  expect(ids(await list())).toEqual([second.id, first.id]);
  const selected = await act("select", { window: first.id });
  expect(selected.body.map((window: Window) => window.active)).toEqual([false, true]);
  expect((await api.get("/api/terminals")).body.ROW.map((window: Window) => window.id)).toEqual([
    second.id,
    first.id,
  ]);
});

test("windows are renamed and moved, and an empty name gives the shell's own back", async () => {
  const { act, list, open: openWindow } = await change("NAMES");
  const one = await openWindow();
  const two = await openWindow();
  const own = one.label;
  const renamed = await act("rename", { window: one.id, title: "  Build  " });
  expect(renamed.body[1]).toMatchObject({ id: one.id, title: "Build", label: "Build" });
  expect(ids((await act("move", { from: 1, to: 0 })).body)).toEqual([one.id, two.id]);
  // A move from a place where nothing is changes nothing.
  expect(ids((await act("move", { from: 7, to: 0 })).body)).toEqual([one.id, two.id]);
  await act("rename", { window: one.id, title: "" });
  const [unnamed] = await list();
  expect(unnamed?.title).toBeUndefined();
  expect(unnamed?.label).toBe(own);
});

test("closing the active window makes its neighbour active, and closing twice is fine", async () => {
  const { act, open: openWindow } = await change("CLOSE");
  const one = await openWindow();
  const two = await openWindow();
  const closed = await act("close", { window: two.id });
  expect(closed.body).toMatchObject([{ id: one.id, active: true }]);
  expect((await act("close", { window: two.id })).status).toBe(200);
  expect((await act("close", { window: one.id })).body).toEqual([]);
});

test("a window is split in panes, which are focused and closed one by one", async () => {
  const { act, open: openWindow, owner } = await change("PANES");
  const window = await openWindow();
  const [split] = (await act("split", { window: window.id, direction: "down" })).body as Window[];
  expect(split?.panes).toHaveLength(2);
  const other = split?.panes.find((pane: string) => pane !== window.id) as string;
  expect(split?.activePane).toBe(other);
  expect((await act("focus-pane", { window: window.id, pane: window.id })).body[0].activePane).toBe(
    window.id,
  );
  // Each pane is a terminal of its own.
  const viewer = await open(owner, { session: other });
  viewer.type("echo in-$((40+2))\r");
  await viewer.shows("in-42");
  const read = await api.get(`/api/${owner}/terminal/screen?pane=${other}`);
  expect(read.body).toMatchObject({ pane: other, window: window.id });
  const left = await act("close-pane", { window: window.id, pane: other });
  expect(left.body[0].panes).toEqual([window.id]);
});

test("a window that is not there, a wrong action and an unknown change are refused", async () => {
  const { act, open: openWindow } = await change("REFUSED");
  await openWindow();
  for (const [action, body] of [
    ["select", { window: "w-none" }],
    ["rename", { window: "w-none", title: "x" }],
    ["rename", { title: "x" }],
    ["close", {}],
    ["dance", {}],
  ] as const)
    expect((await act(action, body)).status).toBe(400);
  for (const path of ["terminal", "terminal/windows", "terminal/screen", "tabs"])
    expect((await api.get(`/api/changes/NOWHERE/${path}`)).status).toBe(404);
  expect((await windowsOf(api, "changes/NOWHERE").act("new")).status).toBe(404);
});

test("a shell that ends takes its window away and tells its viewer", async () => {
  const { list, open: openWindow, owner } = await change("EXIT");
  const window = await openWindow();
  const viewer = await open(owner);
  viewer.type("echo last-$((40+2)); exit 3\r");
  await viewer.closed;
  expect(viewer.output()).toContain("last-42");
  expect(viewer.frames().at(-1)).toEqual({ type: "exit" });
  await until(list, []);
  // What it showed can still be read, with how it ended.
  const { body } = await api.get(`/api/${owner}/terminal/screen?window=${window.id}`);
  expect(body.ended).toMatchObject({ exitCode: 3 });
  expect(body.screen.join("\n")).toContain("last-42");
});

test("a new window follows the active one's folder, unless it names another", async () => {
  const { open: openWindow, owner, dir, list } = await change("FOLDER");
  await corvi.write("changes/FOLDER/inner/file", "");
  await corvi.write("changes/FOLDER/third/file", "");
  await openWindow();
  const viewer = await open(owner);
  // A shell says where it is with this sequence.
  viewer.type(`cd inner && printf '\\033]7;file://%s%s\\007' "$(uname -n)" "$PWD"\r`);
  await until(async () => (await list())[0]?.cwd, join(dir, "inner"));
  const folderOf = async (body: object): Promise<string> => {
    const { id } = await openWindow(body);
    const pane = await open(owner, { session: id });
    return (await environmentOf(pane, `folder-${id}`)).PWD as string;
  };
  expect(await folderOf({ directory: join(dir, "third") })).toBe(join(dir, "third"));
  await windowsOf(api, owner).act("select", { window: (await list()).at(-1)?.id });
  expect(await folderOf({})).toBe(join(dir, "inner"));
  expect(await folderOf({ directory: "change" })).toBe(dir);
});

test("the first message describes the screen, and input and output are bytes", async () => {
  const { open: openWindow, owner } = await change("BYTES");
  const window = await openWindow();
  const viewer = await open(owner, { cols: 100, rows: 30 });
  expect(typeof viewer.received[0]).toBe("string");
  const [first] = viewer.frames();
  expect(["snapshot", "reset"]).toContain(first?.type as string);
  expect(first?.sessionId).toBe(window.id);
  expect(typeof first?.incarnation).toBe("number");
  viewer.type("printf 'r\\303\\251sum\\303\\251 %s\\n' \"$(stty size)\"\r");
  await viewer.shows("résumé 30 100");
  // Text that is no message the server knows is not typed, and does not end the socket.
  viewer.send("echo typed-as-text");
  viewer.send(JSON.stringify({ type: "unknown" }));
  viewer.type("echo still-$((40+2))\r");
  await viewer.shows("still-42");
  expect(viewer.output()).not.toContain("typed-as-text");
});

test("a large paste reaches the program whole and unchanged", async () => {
  const { open: openWindow, owner } = await change("PASTE");
  await openWindow();
  const viewer = await open(owner);
  const bytes = new Uint8Array(200_000).map((_, at) => (at * 7) % 256);
  const file = join(corvi.root(), "pasted");
  viewer.type(
    `stty raw -echo; echo rea''dy; head -c ${bytes.length} > ${file}.part; mv ${file}.part ${file}\r`,
  );
  await viewer.shows("ready");
  viewer.send(bytes);
  await waitFor("the paste", () => Promise.resolve(existsSync(file)));
  expect(Bun.deepEquals(new Uint8Array(await Bun.file(file).arrayBuffer()), bytes)).toBe(true);
});

test("a resize reaches the program, and the screen that is read has that size", async () => {
  const { open: openWindow, owner } = await change("SIZE");
  await openWindow();
  const viewer = await open(owner);
  viewer.type("trap 'echo now $(stty size)' WINCH\r");
  viewer.type("echo set-$((40+2))\r");
  await viewer.shows("set-42");
  viewer.resize(61, 17);
  await waitFor("the new size", async () => {
    // The shell runs its trap before the next prompt.
    viewer.type("\r");
    return viewer.output().includes("now 17 61");
  });
  await until(
    async () => {
      const { cols, rows } = (await api.get(`/api/${owner}/terminal/screen`)).body;
      return { cols, rows };
    },
    { cols: 61, rows: 17 },
  );
});

/** The size the program has, as the shell in it says. */
const sizeIn = async (viewer: Viewer, name: string): Promise<string> => {
  viewer.type(`echo ${name}-$(stty size | tr ' ' x)-\r`);
  const said = new RegExp(`${name}-(\\d+x\\d+)-`);
  await viewer.until("the size", () => said.test(viewer.output()));
  return said.exec(viewer.output())?.[1] as string;
};

test("two viewers see and type in the same terminal, which has the size of the one that took over", async () => {
  const { open: openWindow, owner } = await change("TWO");
  await openWindow();
  const first = await open(owner, { cols: 90, rows: 30 });
  await first.stands(90, 30, true);
  first.type("echo one-$((40+2))\r");
  await first.shows("one-42");
  const second = await open(owner, { cols: 60, rows: 20 });
  // The second has the screen as it was, and leads. The first is told, and gets the screen in that size.
  expect(second.frames()[0]?.data).toContain("one-42");
  await second.stands(60, 20, true);
  await first.stands(60, 20, false);
  expect(await sizeIn(second, "its")).toBe("20x60");
  first.type("echo from-first-$((40+2))\r");
  second.type("echo from-second-$((40+2))\r");
  for (const viewer of [first, second]) {
    await viewer.shows("from-first-42");
    await viewer.shows("from-second-42");
  }
  // Only the one that leads changes the size.
  first.resize(100, 40);
  expect(await sizeIn(first, "still")).toBe("20x60");
  second.resize(70, 25);
  await first.stands(70, 25, false);
  expect(await sizeIn(first, "now")).toBe("25x70");
  // It was not sent its own size back.
  expect(second.frames()).toHaveLength(1);
  second.close();
  await first.stands(70, 25, true);
  first.resize(100, 40);
  await until(() => sizeIn(first, `back${Date.now()}`), "40x100");
});

test("a viewer that follows leaves the size to another, and leads when there is none", async () => {
  const { open: openWindow, owner } = await change("FOLLOW");
  await openWindow();
  const first = await open(owner, { cols: 90, rows: 30, follow: true });
  await first.stands(90, 30, true);
  const second = await open(owner, { cols: 60, rows: 20, follow: true });
  await second.stands(90, 30, false);
  expect(first.frames()).toHaveLength(1);
  expect(await sizeIn(second, "its")).toBe("30x90");
  // All are told how it ends.
  second.type("exit\r");
  for (const viewer of [first, second]) {
    await viewer.closed;
    expect(viewer.frames().at(-1)).toEqual({ type: "exit" });
  }
});

test("the program has the size of the screen, also when one viewer resizes while another takes over", async () => {
  const { open: openWindow, owner } = await change("RACE");
  const { id } = await openWindow();
  const sizes = async (): Promise<readonly string[]> => {
    const { cols, rows } = (await api.get(`/api/${owner}/terminal/screen`)).body;
    const reader = await open(owner, { follow: true });
    const told = await sizeIn(reader, "at");
    reader.close();
    return [told, `${rows}x${cols}`];
  };
  for (let round = 0; round < 4; round++) {
    const first = await open(owner, { cols: 60, rows: 20 });
    const second = open(owner, { cols: 200 + round, rows: 50, session: id });
    for (let step = 0; step < 50; step++) first.resize(80 + (step % 50), 20);
    await (await second).stands(200 + round, 50, true);
    // What the first still had under way is done once it is answered by the shell.
    await sizeIn(first, "settled");
    const [told, shown] = await sizes();
    expect(told).toBe(shown as string);
    first.close();
    (await second).close();
  }
});

/** A viewer that follows and takes nothing after its first screen, until `resume`. */
const stuckViewer = async (
  owner: string,
): Promise<{ readonly resume: () => void; readonly ended: Promise<void> }> => {
  const { hostname, port } = new URL(corvi.server().url);
  const began = Promise.withResolvers<void>();
  const ended = Promise.withResolvers<void>();
  let heard = "";
  const socket = await Bun.connect({
    hostname,
    port: Number(port),
    socket: {
      data: (from, data) => {
        heard = (heard + data.toString("latin1")).slice(-65_536);
        if (!heard.includes('"leads":false')) return;
        from.pause();
        began.resolve();
      },
      close: () => ended.resolve(),
    },
  });
  socket.write(
    `GET /api/${owner}/terminal/socket?cols=80&rows=24&follow=1 HTTP/1.1\r\nHost: ${hostname}:${port}\r\n` +
      `Connection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ${btoa("0123456789abcdef")}\r\n\r\n`,
  );
  await began.promise;
  return { resume: () => socket.resume(), ended: ended.promise };
};

test("a viewer that follows and takes nothing holds up nobody, and is let go", async () => {
  const { open: openWindow, owner } = await change("STUCK");
  await openWindow();
  const first = await open(owner);
  const stuck = await stuckViewer(owner);
  const began = performance.now();
  first.type("head -c 40000000 /dev/zero | tr '\\0' x; echo flood-$((40+2))\r");
  await first.until("the end of the flood", ({ received }) =>
    received
      .slice(-5)
      .map((data) => (typeof data === "string" ? "" : new TextDecoder().decode(data)))
      .join("")
      .includes("flood-42"),
  );
  // The server waits this long for one that leads.
  expect(performance.now() - began).toBeLessThan(5_000);
  stuck.resume();
  await stuck.ended;
});

test("a viewer that comes back gets the scrollback, and the shell ran on without one", async () => {
  const { open: openWindow, owner, shown } = await change("BACK");
  const window = await openWindow();
  const viewer = await open(owner);
  viewer.type("i=0; while [ $i -lt 200 ]; do i=$((i+1)); echo line-$i-; done\r");
  await viewer.shows("line-200-");
  viewer.type(
    "x=kept; printf '\\033[31mred\\033[0m\\n'; while [ ! -e go ]; do sleep 0.05; done; echo un$x\r",
  );
  await viewer.shows("\x1b[31mred");
  viewer.close();
  await viewer.closed;
  await corvi.write("changes/BACK/go", "");
  await waitFor("output nobody watched", async () => (await shown(window.id)).includes("unkept"));
  const again = await open(owner);
  const data = again.frames()[0]?.data as string;
  for (const text of ["line-1-", "line-200-", "unkept"]) expect(data).toContain(text);
  expect(data).toMatch(/\x1b\[(?:0;)?31mred/); // eslint-disable-line no-control-regex
  again.type("echo still-$x\r");
  await again.shows("still-kept");
});

test("a full-screen program and its modes are there again for the next viewer", async () => {
  const { open: openWindow, owner } = await change("MODES");
  await openWindow();
  const viewer = await open(owner);
  viewer.type("echo before-$((40+2))\r");
  await viewer.shows("before-42");
  viewer.type(
    "printf '\\033[?1049h\\033[H\\033[2J\\033[?2004h\\033[?1000h\\033[?1006h\\033[5;7Hfull-%s' $((40+2)); read x; printf '\\033[?1049l'\r",
  );
  await viewer.shows("full-42");
  const again = await open(owner);
  const data = again.frames()[0]?.data as string;
  // Two ways to say the same: the second keeps the cursor of the screen it covers.
  const covers = data.search(/\x1b\[\?104[79]h/); // eslint-disable-line no-control-regex
  for (const mode of ["\x1b[?2004h", "\x1b[?1000h", "\x1b[?1006h"]) expect(data).toContain(mode);
  // The screen it covers is sent too, before it, for when the program ends.
  expect(data.indexOf("before-42")).toBeGreaterThan(-1);
  expect(data.indexOf("before-42")).toBeLessThan(covers);
  expect(data.indexOf("full-42")).toBeGreaterThan(covers);
  const covered = (await api.get(`/api/${owner}/terminal/screen`)).body;
  expect(covered.screen[4]).toBe("      full-42");
  expect(covered.screen.join("\n")).not.toContain("before-42");
  again.type("\r");
  await until(
    async () => (await api.get(`/api/${owner}/terminal/screen`)).body.screen.join("\n").includes("before-42"),
    true,
  );
});

test("a socket for a window that is not there is refused", async () => {
  const { open: openWindow, owner } = await change("GONE");
  await openWindow();
  await expect(open(owner, { session: "w-none" })).rejects.toThrow("refused");
  await expect(open("changes/NOWHERE")).rejects.toThrow("refused");
});

test("a screen is read as lines, with as much scrollback as asked for", async () => {
  const { open: openWindow, owner } = await change("LINES");
  const window = await openWindow();
  const viewer = await open(owner, { cols: 40, rows: 10 });
  viewer.type("i=0; while [ $i -lt 30 ]; do i=$((i+1)); echo row-$i-; done\r");
  await viewer.shows("row-30-");
  const read = (query: string): Promise<Answer> => api.get(`/api/${owner}/terminal/screen${query}`);
  await until(async () => (await read("")).body.screen.join("\n").includes("row-30-"), true);
  const { body } = await read(`?window=${window.id}&lines=5`);
  expect(body).toMatchObject({ pane: window.id, window: window.id, cols: 40, rows: 10 });
  expect(body.scrollback).toHaveLength(5);
  expect(body.scrollbackRows).toBeGreaterThan(5);
  const numbers = [...body.scrollback, ...body.screen].flatMap((line: string) =>
    line.startsWith("row-") ? [Number(line.split("-")[1])] : [],
  );
  expect(numbers).toEqual(Array.from({ length: numbers.length }, (_, at) => 31 - numbers.length + at));
  expect((await read("")).body.scrollback).toEqual([]);
  for (const query of ["?lines=1001", "?lines=-1", "?lines=x", `?window=${window.id}&pane=${window.id}`])
    expect((await read(query)).status).toBe(400);
  expect((await read("?window=w-none")).status).toBe(404);
});

test("a pane knows its change, itself and the `corvi` command, not the pane Corvi runs in", async () => {
  const { open: openWindow, owner, dir } = await change("ENV");
  const window = await openWindow();
  const viewer = await open(owner);
  const env = await environmentOf(viewer, "change");
  expect(env).toMatchObject({
    CORVI_CHANGE_ID: "ENV",
    CORVI_CHANGE_DIR: dir,
    CORVI_SESSION_ID: window.id,
    CORVI_SESSION_INCARNATION: String(viewer.frames()[0]?.incarnation),
  });
  expect((env.PATH ?? "").split(":").some((folder) => existsSync(join(folder, "corvi")))).toBe(true);
  for (const name of ["TMUX", "TMUX_PANE", "OPENCODE_SESSION_ID", "CORVI_PROJECT_ID", "CORVI_SUBAGENT_ID"])
    expect(env[name]).toBeUndefined();
});

/** Report from the pane a viewer looks at. */
const reporterFor = (viewer: Viewer): ReturnType<typeof reporterIn> => {
  const { sessionId, incarnation } = viewer.frames()[0] as Frame;
  return reporterIn(corvi.root(), {
    CORVI_SESSION_ID: String(sessionId),
    CORVI_SESSION_INCARNATION: String(incarnation),
  });
};

test("what an agent reports shows in its window, in every list, and in the event log", async () => {
  const { list, open: openWindow, owner } = await change("STATUS");
  await openWindow();
  const report = reporterFor(await open(owner));
  const events = await corvi.events();
  const working = await report(
    "working",
    "--name",
    "pi",
    "--session-name",
    "Fix login",
    "--message",
    "Reads.",
  );
  expect(working).toMatchObject({ code: 0 });
  await events.next(({ event }) => event === "windows");
  const [window] = await list();
  expect(window).toMatchObject({ agent: true, working: true, attention: false, icon: "agent" });
  expect(window?.label).toContain("Fix login");
  expect((await api.get("/api/terminals")).body.STATUS[0]).toMatchObject({ working: true });
  await report("waiting", "--name", "pi", "--reason", "input", "--blocked", "--message", "Which one?");
  expect(statusOf((await list())[0])).toEqual({ working: false, attention: true, reason: "input" });
  await report("working", "--name", "pi");
  await report("waiting", "--name", "pi", "--reason", "done", "--message", "Done.");
  expect(statusOf((await list())[0])).toEqual({ working: false, attention: true, reason: "done" });
  await report("clear");
  expect(statusOf((await list())[0])).toEqual({ working: false, attention: false, reason: undefined });
  const logged = (await api.get("/api/event-log?change=STATUS")).text;
  for (const kind of ["terminal.opened", "agent.working", "agent.input", "agent.done"])
    expect(logged).toContain(kind);
});

test("a status is taken as JSON too, and only for a pane that runs", async () => {
  const { list, open: openWindow, owner } = await change("WIRE");
  await openWindow();
  const { sessionId, incarnation } = (await open(owner)).frames()[0] as Record<string, unknown>;
  const send = (body: object): Promise<Answer> => api.post("/api/terminals/status", body);
  const reported = await send({ sessionId, incarnation, status: "waiting", reason: "input", name: "claude" });
  expect(reported.status).toBe(200);
  expect(reported.body).toEqual({ ok: true });
  expect((await list())[0]).toMatchObject({ agent: true, attention: true, attentionReason: "input" });
  for (const body of [
    { sessionId, incarnation, status: "dancing" },
    { sessionId, incarnation, status: "waiting", reason: "bored" },
    { sessionId, incarnation, status: "working", message: "x".repeat(401) },
    { sessionId, incarnation: Number(incarnation) + 1, status: "working" },
    { sessionId: "w-none", incarnation, status: "working" },
    { status: "working" },
  ])
    expect((await send(body)).status).toBe(400);
  expect((await list())[0]).toMatchObject({ working: false, attention: true });
});

test("`corvi status` says by its exit code what was wrong", async () => {
  // Outside a pane, for a pane that is not there, and a reason only a waiting agent has.
  expect((await cli(["status", "working"])).code).toBe(1);
  const env = { CORVI_SESSION_ID: "w-none", CORVI_SESSION_INCARNATION: "1" };
  expect((await cli(["status", "working"], { env })).code).toBe(4);
  expect((await cli(["status", "working", "--reason", "done"], { env })).code).toBe(2);
});

test("an attachment is kept in the change under a name of its own", async () => {
  const { dir } = await change("ATTACH");
  const attach = (name: string, bytes: Uint8Array | string): Promise<Answer> =>
    api.post(`/api/changes/ATTACH/terminal/attachments?name=${encodeURIComponent(name)}`, bytes);
  const bytes = new Uint8Array([0, 255, 13, 10, 7]);
  const first = await attach("shot.png", bytes);
  expect(first.status).toBe(200);
  expect(first.body).toEqual({ path: join(dir, ".attachments", "shot.png") });
  expect(new Uint8Array(await Bun.file(first.body.path).arrayBuffer())).toEqual(bytes);
  expect(basename((await attach("shot.png", "x")).body.path)).toBe("shot-1.png");
  expect((await attach("../../../out.png", "x")).body.path).toBe(join(dir, ".attachments", "out.png"));
  expect(existsSync(join(corvi.root(), "out.png"))).toBe(false);
  expect((await attach("empty.png", "")).status).toBe(400);
});

test("a change's tabs are those of the extensions its workspace has on", async () => {
  await change("TABS");
  expect((await api.get("/api/changes/TABS/tabs")).body.tabs).toMatchObject([
    { id: "review", extension: "review" },
  ]);
  await change("NO-TABS", { workspace: "bare" });
  expect((await api.get("/api/changes/NO-TABS/tabs")).body).toEqual({ tabs: [] });
});

test("a project has terminals too, listed under its own key", async () => {
  const project = (await api.post("/api/projects", { title: "Shop" })).body;
  const socket = "/api/projects/main/shop/terminal/socket";
  expect((await api.get("/api/projects/shop/terminal")).body).toEqual({ url: socket });
  const { open: openWindow, act, list } = windowsOf(api, "projects/shop");
  const window = await openWindow();
  const viewer = await open("projects/main/shop");
  const env = await environmentOf(viewer, "project");
  expect(env).toMatchObject({
    PWD: project.path,
    CORVI_PROJECT_WORKSPACE: "main",
    CORVI_PROJECT_ID: "shop",
    CORVI_SESSION_ID: window.id,
  });
  expect(env.CORVI_CHANGE_ID).toBeUndefined();
  expect(ids((await api.get("/api/terminals")).body["project/main/shop"])).toEqual([window.id]);
  expect((await api.get("/api/projects/shop/terminal/screen")).body.window).toBe(window.id);
  const attached = await api.post("/api/projects/shop/terminal/attachments?name=a.txt", "x");
  expect(attached.body.path).toBe(join(project.path, ".attachments", "a.txt"));
  // The project's history does not take the attachments in.
  expect(await Bun.file(join(project.path, ".attachments", ".gitignore")).text()).toStartWith("*");
  // A project with open windows is not put away.
  const { revision } = (await api.get("/api/projects/shop")).body;
  expect((await api.patch("/api/projects/shop", { revision, archived: true })).status).toBe(409);
  await act("close", { window: window.id });
  await until(list, []);
  expect((await api.patch("/api/projects/shop", { revision, archived: true })).status).toBe(200);
  expect((await act("new")).status).toBe(400);
  expect(await list()).toEqual([]);
  expect((await api.get("/api/projects/nothing/terminal")).status).toBe(404);
  expect((await windowsOf(api, "projects/nothing").act("new")).status).toBe(404);
  await expect(open("projects/main/nothing")).rejects.toThrow("refused");
});

test("a terminal, its place in the row and its session outlive the server", async () => {
  const { act, list, open: openWindow, owner, shown } = await change("LIVES");
  const agent = await openWindow();
  const other = await openWindow();
  await act("rename", { window: other.id, title: "Other" });
  await act("select", { window: agent.id });
  const viewer = await open(owner, { cols: 90, rows: 20 });
  const report = reporterFor(viewer);
  await report("waiting", "--name", "pi", "--reason", "input", "--agent-session", "session-1");
  viewer.type("kept=yes; echo pid-$$-; while [ ! -e go ]; do sleep 0.05; done; echo went-on-$kept\r");
  await viewer.shows("pid-");
  await waitFor("the shell's pid", () => Promise.resolve(/pid-\d+-/.test(viewer.output())));
  const pid = /pid-(\d+)-/.exec(viewer.output())?.[1];
  const before = (await api.get("/api/terminals/host")).body;
  expect(before).toMatchObject({ running: true, stale: [] });

  await corvi.server().stop();
  // It works on while no server runs.
  await corvi.write("changes/LIVES/go", "");
  await corvi.restart();

  const [second, first] = await list();
  expect(first).toMatchObject({ id: agent.id, active: true });
  expect(second).toMatchObject({ id: other.id, title: "Other", active: false });
  expect(first?.agentSessions).toEqual([{ harness: "pi", sessionId: "session-1", pane: agent.id }]);
  // What an agent said before is not known to be true any more.
  expect(statusOf(first)).toEqual({ working: false, attention: false, reason: undefined });
  expect((await api.get("/api/terminals/host")).body.identity).toEqual(before.identity);
  await waitFor("what it printed meanwhile", async () => (await shown(agent.id)).includes("went-on-yes"));
  const again = await open(owner, { cols: 90, rows: 20 });
  expect(again.frames()[0]?.data).toContain(`pid-${pid}-`);
  again.type("echo same-$$-$kept\r");
  await again.shows(`same-${pid}-yes`);
  // The identity a pane was given goes on being valid.
  expect((await report("working", "--name", "pi")).code).toBe(0);
});

test("a server that stops tells no viewer that another one took over", async () => {
  // Whether a word still arrives before the server is gone is a race: with more of them it shows sooner.
  const watching: Viewer[] = [];
  for (const id of ["GOES-1", "GOES-2", "GOES-3", "GOES-4", "GOES-5", "GOES-6"]) {
    const { open: openWindow, owner } = await change(id);
    await openWindow();
    watching.push(await open(owner));
  }
  await corvi.restart();
  for (const viewer of watching) {
    await viewer.closed;
    expect(lastWords(viewer)).toEqual([]);
  }
});

test("a finished change opens no terminal", async () => {
  await change("DONE");
  expect((await api.post("/api/changes/DONE/cancel", {})).status).toBe(200);
  expect((await api.get("/api/changes/DONE/terminal")).status).toBe(400);
  const { act, list } = windowsOf(api, "changes/DONE");
  expect((await act("new")).status).toBeGreaterThanOrEqual(400);
  expect(await list()).toEqual([]);
  await expect(open("changes/DONE")).rejects.toThrow("refused");
  expect((await api.post("/api/changes/DONE/terminal/attachments?name=a", "x")).status).toBe(400);
});

// Last, these three: they end every terminal of this file.
test("a viewer whose terminal host is gone is not told that another one took over", async () => {
  const { open: openWindow, owner } = await change("CRASH");
  await openWindow();
  const viewer = await open(owner);
  const { pid } = await corvi.json("state", "corvi", "host.sock.owner.json");
  process.kill(pid, "SIGKILL");
  await viewer.closed;
  expect(lastWords(viewer)).toEqual([]);
});

test("starting the terminal host again ends all terminals", async () => {
  const { list, open: openWindow, owner } = await change("HOST");
  await openWindow();
  const viewer = await open(owner);
  const { sessions } = (await api.get("/api/terminals/host")).body;
  expect(sessions.live).toBeGreaterThan(0);
  const answer = await api.post("/api/terminals/host/restart");
  expect(answer.status).toBe(200);
  await viewer.closed;
  await until(list, []);
  const window = await openWindow();
  expect(ids(await list())).toEqual([window.id]);
  expect((await api.get("/api/terminals/host")).body).toMatchObject({
    running: true,
    stale: [],
    sessions: { live: 1, working: 0 },
  });
});

test("a terminal host that is stopped takes its terminals along, and the next terminal starts another", async () => {
  const { list, open: openWindow, owner } = await change("STOP");
  await openWindow();
  const viewer = await open(owner);
  viewer.type("echo pid-$$-\r");
  await waitFor("the shell's pid", () => Promise.resolve(/pid-\d+-/.test(viewer.output())));
  const pid = Number(/pid-(\d+)-/.exec(viewer.output())?.[1]);
  const none = { running: false, identity: null, stale: [] };
  expect((await api.post("/api/terminals/host/stop")).body).toEqual(none);
  await viewer.closed;
  await waitFor("the shell to end", () => Promise.resolve(!pidAlive(pid)));
  await until(list, []);
  // Looking does not start one, and there is nothing to stop any more.
  expect((await api.post("/api/terminals/host/stop")).body).toEqual(none);
  const window = await openWindow();
  expect(ids(await list())).toEqual([window.id]);
  expect((await api.get("/api/terminals/host")).body.sessions).toEqual({ live: 1, working: 0 });
});
