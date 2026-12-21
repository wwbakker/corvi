import { afterAll, afterEach, expect, test } from "bun:test";
import { LOCAL_WORKER } from "@corvi/contracts/runners";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { captureErrors } from "@corvi/test-support/console";
import { testTempDir } from "@corvi/test-support/temp";
import { waitFor, writeOnceQuiet } from "@corvi/test-support/wait";
import { workerClient, closeLocalWorker } from "../src/node/server/workers.ts";
import { SessionNotFoundError } from "@corvi/workers/node/host-client";
import {
  closeAttachments,
  flushScreens,
  openSession as openHostSession,
  readScreen,
  type ScreenText,
} from "../src/node/server/session.ts";
import { hubs, type Hub } from "../src/node/server/hub.ts";
import { PAUSE_UNAPPLIED_BYTES, SWEEP_TICK_MS } from "../src/node/server/session-log.ts";
import { hubStats, screenForTest } from "../src/node/server/hub-stats.ts";
import { clearSnapshots, setSnapshot, snapshotOf } from "../src/node/server/snapshots.ts";

/**
 * The WebSocket hub and its server-owned screen, against a real host session. The host must run
 * on Node, so the host client is pointed at `node`; its state (the socket, the screen store) is
 * this file's own temp tree, and the host is shut down when the file ends. No windows: a change's
 * shell here is one host session, which is all the hub knows about.
 *
 * These pin the properties the pivot depends on: the screen is fed while no page is attached, a
 * page gets the snapshot and then every byte after it, detach-never-kill keeps the screen,
 * one-live-client, and no host-listener leak.
 */
// The env this file mutates, saved so a co-located test file does not inherit it (bun runs the
// files of a run in one process).
const savedEnv = {
  CORVI_HOST_RUNTIME: process.env.CORVI_HOST_RUNTIME,
  XDG_STATE_HOME: process.env.XDG_STATE_HOME,
};
const restoreEnv = (): void => {
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
};
process.env.CORVI_HOST_RUNTIME = "node";
const dir = await testTempDir("hub");
process.env.XDG_STATE_HOME = join(dir, "state");
// The host connection is one per process, and in a single-process run an earlier file may have
// left one open on its own state directory: drop it, so this file's host is this file's.
await closeLocalWorker();

type SnapshotFrame = { readonly data: string; readonly offset: number };
type Collector = {
  readonly chunks: Uint8Array[];
  readonly snapshots: SnapshotFrame[];
  readonly stops: ("exit" | "detached")[];
  readonly send: (chunk: Uint8Array) => void;
  readonly snapshot: (frame: SnapshotFrame) => void;
  onStop: (reason: "exit" | "detached") => void;
};
const collector = (): Collector => {
  const chunks: Uint8Array[] = [];
  const snapshots: SnapshotFrame[] = [];
  const stops: ("exit" | "detached")[] = [];
  return {
    chunks,
    snapshots,
    stops,
    send: (chunk) => chunks.push(chunk),
    snapshot: (frame) => snapshots.push(frame),
    onStop: (reason) => stops.push(reason),
  };
};
/** The host session of each change's shell: what the application's window registry would answer
 * for the change's active pane. */
const shells = new Map<string, string>();

/** A page's session on the change's shell. No window keeps its screen after the session ends. */
const openSession = (
  change: string,
  size: { readonly cols: number; readonly rows: number },
): ReturnType<typeof openHostSession> =>
  openHostSession(LOCAL_WORKER, shells.get(change)!, size, () => false);

/** The change's shell, opened explicitly on the host, and a page's session on it: a page attaches
 * to a session that exists, and only an explicit open creates one. */
const openShell = async (
  change: string,
  size: { cols: number; rows: number } = { cols: 80, rows: 24 },
  command: readonly string[] = ["sh", "-i"],
): Promise<Awaited<ReturnType<typeof openSession>>> => {
  const id = `${change.toLowerCase()}-shell`;
  await (
    await workerClient(LOCAL_WORKER)
  ).open(id, { cwd: dir, command: [...command], ...size, metadata: { change } });
  shells.set(change, id);
  return openSession(change, size);
};

/** The live bytes a collector has received, as text. */
const live = (collector: Collector): string =>
  Buffer.concat(collector.chunks.map((chunk) => Buffer.from(chunk))).toString("utf8");
const saw = (collector: Collector, text: string): boolean => live(collector).includes(text);
/** The screen as the last snapshot handed to a collector. */
const screenOf = (collector: Collector): string => collector.snapshots.map((frame) => frame.data).join("");

/** The host's emitted byte offset for a session (monotonic). */
const lastSeq = async (sessionId: string): Promise<number> =>
  (await (await workerClient(LOCAL_WORKER)).list()).find((entry) => entry.id === sessionId)?.lastSeq ?? 0;

/** Write a command once the shell's prompt has settled, then wait until the host has emitted the
 * command's echo *and* its output: the echo is `command.length` bytes, so waiting past it plus the
 * output line means the marker reached the host's stream (`writeOnceQuiet`). */
const runAndWait = (
  session: { sessionId: string; write: (data: string) => void },
  command: string,
): Promise<void> =>
  writeOnceQuiet(
    () => lastSeq(session.sessionId),
    () => session.write(command),
    command.length + 12,
  );

afterEach(() => {
  closeAttachments();
  clearSnapshots();
});

afterAll(async () => {
  await closeLocalWorker();
  await rm(dir, { recursive: true, force: true });
  restoreEnv();
});

test("the screen is fed with no page attached", async () => {
  const session = await openShell("HUB-1");
  const before = collector();
  session.attach(before.send, before.snapshot, before.onStop);
  // Prove the attach works at all, then detach so the next output is produced with no page.
  await waitFor("the first attach", async () => before.snapshots.length > 0, 25_000);
  before.onStop = () => undefined;
  session.kill();

  // Produced with no page attached: the screen is still fed it, so a later attach's snapshot
  // carries it without any byte replay.
  const command = "echo PRE_$(( 0 + 1 ))_MARK\n";
  await runAndWait(session, command);

  const first = collector();
  session.attach(first.send, first.snapshot, first.onStop);
  await waitFor("the snapshot", async () => first.snapshots.length > 0, 25_000);
  // The screen was fed with no page, so the output is in the snapshot; if the host's last bytes
  // were still in flight to the server when the attach serialized, they arrive as the immediate
  // live bytes, which is the same screen. Either way the page sees it without a replay.
  await waitFor(
    "the mark on the screen",
    async () => (screenOf(first) + live(first)).includes("PRE_1_MARK"),
    15_000,
  );
  expect(screenOf(first) + live(first)).toContain("PRE_1_MARK");
  expect(hubStats().attached).toBe(1);
  expect(hubStats().subscribers).toBe(1);

  // A reattach is a new socket (a new `openSession`), not a second `attach` on the same object.
  // The previous page's socket is still closing, so its subscriber is still in the hub: the
  // reattach supersedes it and is served the screen, rather than being answered with `exit`.
  const reattached = await openSession("HUB-1", { cols: 80, rows: 24 });
  const second = collector();
  reattached.attach(second.send, second.snapshot, second.onStop);
  expect(first.stops).toEqual(["detached"]);
  await waitFor("the second snapshot", async () => second.snapshots.length > 0, 25_000);
  expect(screenOf(second)).toContain("PRE_1_MARK");
  expect(hubStats().subscribers).toBe(1);
  reattached.write("echo ONE_$(( 0 + 1 ))_MARK\n");
  await waitFor("the new subscriber to see the output", async () => saw(second, "ONE_1_MARK"), 25_000);
  // The hub hands each chunk to all its subscribers at once, so the first page would have it too.
  expect(saw(first, "ONE_1_MARK")).toBe(false);
}, 60_000);

test("a flood of binary output is parsed whole, with a bounded backlog and nothing logged", async () => {
  // Invalid escape sequences (a DEL inside one), as a printed binary is full of: each one is a
  // parsing error to xterm. More of them than its 50 MB queue takes.
  const garbage = join(dir, "garbage.bin");
  await Bun.write(garbage, "\x1b[\x7f\x1b(\x7fbinary\x00\xff\r\n".repeat(500_000));
  const copies = Array.from({ length: 8 }, () => garbage).join(" ");
  using errors = captureErrors();
  const session = await openShell("HUB-FLOOD", undefined, [
    "sh",
    "-c",
    `stty -opost -echo; read go; cat ${copies}; printf '\\030\\033cEND_MARK'; read wait`,
  ]);
  const hub = [...hubs.values()].find((candidate) => candidate.id === session.sessionId)!;
  let backlog = 0;
  const sample = setInterval(() => {
    backlog = Math.max(backlog, hub.unapplied);
  }, 1);
  session.write("go\n");
  await waitFor(
    "the end of the flood",
    async () => hub.screen.text(0).screen.join("").includes("END_MARK"),
    60_000,
  );
  clearInterval(sample);

  expect(hub.received).toBeGreaterThan(8 * Bun.file(garbage).size);
  expect(hub.unapplied).toBe(0);
  // The bound, and what one read of the socket can still deliver after the pause.
  expect(backlog).toBeGreaterThan(0);
  expect(backlog).toBeLessThan(4 * 1024 * 1024);
  expect(errors.lines).toEqual([]);
}, 90_000);

test("an attach retried on a new connection moves the hub there whole, unpaused", async () => {
  const id = "hub-retry-shell";
  const size = { cols: 80, rows: 24 };
  const first = await workerClient(LOCAL_WORKER);
  await first.open(id, {
    cwd: dir,
    command: ["sh", "-c", "yes 0123456789abcdef | head -c 3000000; read wait"],
    ...size,
  });
  await waitFor("the output to be in the host's replay", async () => (await lastSeq(id)) >= 3_000_000);

  // The connection is lost during the attach, and the retry comes before the sweep notices.
  first.attach = async () => {
    first.close();
    while (!first.isClosed()) await Bun.sleep(1); // the poll's step
    throw new Error("the host connection closed");
  };
  await expect(openHostSession(LOCAL_WORKER, id, size, () => false)).rejects.toThrow(
    "the host connection closed",
  );
  const hub = [...hubs.values()].find((candidate) => candidate.id === id)!;
  // The sweep leaves a hub alone while a page attaches: here, the retry comes before it looks.
  hub.attachingPage = true;

  // A parser that is behind: nothing counts as applied until the replay has gone over the bound.
  const write = hub.screen.write;
  let behind: (() => void)[] | undefined = [];
  hub.screen.write = (bytes, seq, onApplied) =>
    write(bytes, seq, () => {
      if (behind === undefined) onApplied?.();
      else if (onApplied !== undefined) behind.push(onApplied);
    });
  const retried = openHostSession(LOCAL_WORKER, id, size, () => false);
  await waitFor("the hub to pause the connection", async () => hub.unapplied > PAUSE_UNAPPLIED_BYTES);
  // What was read before the pause is still on its way through the parser.
  await hub.screen.whenApplied(hub.received);
  const caughtUp = behind;
  behind = undefined;
  for (const applied of caughtUp) applied();

  // The attach's own reply waits behind the replay, so it answers only once the connection is read.
  await retried;
  const second = await workerClient(LOCAL_WORKER);
  expect(second).not.toBe(first);
  expect((await second.list()).some((entry) => entry.id === id && entry.alive)).toBe(true);

  // The hub moved to the new connection whole: the sweep finds it live, and it hears the exit there.
  hub.attachingPage = false;
  // Time that must pass: the sweep looks by the clock, and has to have looked.
  await Bun.sleep(3 * SWEEP_TICK_MS);
  expect(hubs.get(hub.key)).toBe(hub);
  expect(hub.attachment?.client).toBe(second);
  await second.write(id, "\n");
  await waitFor("the hub to hear the session's exit", async () => !hubs.has(hub.key));
  expect(hub.end).toEqual({ exitCode: 0, signal: 0 });
}, 60_000);

test("a screen for a session the host does not have ends at once, instead of waiting forever", async () => {
  // As after the host was replaced: the window still names the session, the host has never seen it.
  const session = { worker: LOCAL_WORKER, id: "hub-missing-shell", incarnation: 1, alive: true };
  await expect(readScreen(session, 0, () => false)).rejects.toBeInstanceOf(SessionNotFoundError);
  expect(hubs.has(`${session.id}#${session.incarnation}`)).toBe(false);
}, 30_000);

test("detaching never kills the shell or the screen, and re-attaching resumes from it", async () => {
  const session = await openShell("HUB-2");
  const first = collector();
  session.attach(first.send, first.snapshot, first.onStop);
  session.write("echo ALIVE_$(( 0 + 1 ))_MARK\n");
  await waitFor("the first output", async () => saw(first, "ALIVE_1_MARK"), 25_000);

  session.kill(); // detach, not kill
  // The screen belongs to the session: the host listener stays while it exists.
  expect(hubStats().attached).toBe(1);
  const alive = (await (await workerClient(LOCAL_WORKER)).list()).filter(
    (entry) => entry.metadata?.change === "HUB-2" && entry.alive,
  );
  expect(alive).toHaveLength(1);

  // Produced while detached, then served to the new page from the screen.
  const command = "echo AGAIN_$(( 0 + 1 ))_MARK\n";
  await runAndWait(session, command);
  const second = collector();
  session.attach(second.send, second.snapshot, second.onStop);
  await waitFor("the resumed screen", async () => screenOf(second).includes("AGAIN_1_MARK"), 25_000);
  expect(screenOf(second)).toContain("ALIVE_1_MARK");
}, 60_000);

test("a second openSession over one session supersedes the first page, not fans out", async () => {
  const first = await openShell("HUB-4");
  first.write("echo FIRST_$(( 0 + 1 ))_MARK\n");
  const one = collector();
  first.attach(one.send, one.snapshot, one.onStop);
  await waitFor("the first output", async () => saw(one, "FIRST_1_MARK"), 25_000);

  // A second session object over the same host session and incarnation. The per-object guard in
  // `openSession` cannot see it; the hub supersedes the old page, so the reattach is served the
  // screen and the old page is told it was detached instead of both receiving the stream.
  const second = await openSession("HUB-4", { cols: 80, rows: 24 });
  const two = collector();
  second.attach(two.send, two.snapshot, two.onStop);
  expect(one.stops).toEqual(["detached"]);
  await waitFor("the second snapshot", async () => screenOf(two).includes("FIRST_1_MARK"), 25_000);
  expect(hubStats().subscribers).toBe(1);

  first.write("echo MORE_$(( 0 + 1 ))_MARK\n");
  await waitFor("the new client to keep receiving", async () => saw(two, "MORE_1_MARK"), 25_000);
  // Handed to every subscriber at once: the old page would have it by now.
  expect(saw(one, "MORE_1_MARK")).toBe(false);
}, 60_000);

test("a superseded page is detached; the session's real end is still exit", async () => {
  const first = await openShell("HUB-6");
  const one = collector();
  first.attach(one.send, one.snapshot, one.onStop);
  await waitFor("the first snapshot", async () => one.snapshots.length > 0, 25_000);

  // A second session object over the same host session supersedes the first: that page is told it
  // was detached, not that the session is gone.
  const second = await openSession("HUB-6", { cols: 80, rows: 24 });
  const two = collector();
  second.attach(two.send, two.snapshot, two.onStop);
  await waitFor("the second snapshot", async () => two.snapshots.length > 0, 25_000);
  expect(one.stops).toEqual(["detached"]);
  expect(hubStats().subscribers).toBe(1);

  // The session really ending is final for the page attached now.
  const client = await workerClient(LOCAL_WORKER);
  await client.kill(second.sessionId);
  await waitFor("the exit", async () => two.stops.length > 0, 25_000);
  expect(two.stops).toEqual(["exit"]);
  // The superseded page is never also told the session ended: it was detached, and only that.
  expect(one.stops).toEqual(["detached"]);
}, 60_000);

test("two concurrent attaches: the newcomer is queued, and the screen keeps every byte", async () => {
  const a = await openShell("HUB-5");
  const b = await openSession("HUB-5", { cols: 80, rows: 24 });
  // A stream whose tail races the attach's serialize window.
  a.write("seq 1 300 | sed 's/^/RACE-/'; echo RACE-DONE\n");
  const one = collector();
  const two = collector();
  // Both attaches in one tick. The hub serves the first and queues the second (newest wins), which
  // then supersedes it: a newcomer is never refused with a final `exit`, and the first's held bytes
  // are still fed to the screen.
  a.attach(one.send, one.snapshot, one.onStop);
  b.attach(two.send, two.snapshot, two.onStop);
  await waitFor("the second snapshot", async () => two.snapshots.length > 0, 25_000);
  expect(one.stops).toEqual(["detached"]);
  expect(hubStats().subscribers).toBe(1);
  await waitFor("the stream to drain", async () => (screenOf(two) + live(two)).includes("RACE-DONE"), 25_000);

  // No byte was orphaned: the screen applied every byte the host had emitted. Let the shell's
  // prompt settle, then measure the host's last offset. The probe's snapshot reports the offset it
  // serialized, which must be at least that — a byte left behind the attach would be lost.
  let total = -1;
  await waitFor("the shell's prompt to settle", async () => {
    const before = total;
    total = await lastSeq(a.sessionId);
    return total === before;
  });
  a.kill();
  const c = await openSession("HUB-5", { cols: 80, rows: 24 });
  const probe = collector();
  c.attach(probe.send, probe.snapshot, probe.onStop);
  await waitFor("the probe snapshot", async () => probe.snapshots.length > 0, 15_000);
  expect(probe.snapshots[0]?.offset).toBeGreaterThanOrEqual(total);
  expect(screenOf(probe)).toContain("RACE-DONE");
}, 60_000);

test("attach/detach does not leak host listeners", async () => {
  const session = await openShell("HUB-3");
  for (let cycle = 0; cycle < 3; cycle++) {
    const seen = collector();
    session.attach(seen.send, seen.snapshot, seen.onStop);
    session.write(`echo CYCLE_${cycle}_$(( 0 + 1 ))_MARK\n`);
    await waitFor(`cycle ${cycle} output`, async () => saw(seen, `CYCLE_${cycle}_1_MARK`), 25_000);
    session.kill();
    // The screen keeps the host listener; detaching must not double it.
    expect(hubStats().attached).toBe(1);
  }
  // If an old data listener had leaked, the last word would be delivered twice.
  const last = collector();
  session.attach(last.send, last.snapshot, last.onStop);
  session.write("echo LEAK_$(( 0 + 1 ))_PROBE\n");
  await waitFor("the probe", async () => saw(last, "LEAK_1_PROBE"), 25_000);
  // A second delivery of the probe would come before the output of the next command.
  session.write("echo AFTER_$(( 0 + 1 ))_PROBE\n");
  await waitFor("the output after it", async () => saw(last, "AFTER_1_PROBE"), 25_000);
  expect(live(last).split("LEAK_1_PROBE").length - 1).toBe(1);
}, 60_000);

test("a hub whose host connection closed is reaped and its page told the session ended", async () => {
  const session = await openShell("HUB-HOST-LOST");
  const page = collector();
  session.attach(page.send, page.snapshot, page.onStop);
  await waitFor("the snapshot", async () => page.snapshots.length > 0, 25_000);

  // The host process is gone, its socket closed. The hub cannot be fed again; the sweep must not
  // leave it warm forever, and the page must hear that the session ended rather than hang.
  await closeLocalWorker();
  await waitFor("the hub to be reaped", async () => hubStats().hubs === 0, 15_000);
  expect(page.stops).toEqual(["exit"]);
}, 60_000);

/** The live hub behind a session, once its host listener is in place. */
const hubOf = async (session: { sessionId: string; incarnation: number }): Promise<Hub> => {
  const key = `${session.sessionId}#${session.incarnation}`;
  await waitFor(
    "the hub to attach the host",
    async () => hubs.get(key)?.attachment?.onData !== undefined,
    15_000,
  );
  return hubs.get(key)!;
};

/** Deliver a chunk at the received offset through the hub's own data listener, as the host would.
 * The screen applies it on a later turn, so the caller can flush in between. */
const receive = (hub: Hub, data: string): void => {
  hub.attachment!.onData!(Buffer.from(data), hub.incarnation, hub.received);
};

test("a flush of a screen still applying its bytes stores what it has and stays dirty", async () => {
  // A silent session fed only here, so no shell output can race the dirty flag.
  const session = await openShell("HUB-LAG", { cols: 80, rows: 24 }, ["sleep", "60"]);
  const hub = await hubOf(session);
  receive(hub, "LAG_BEFORE\r\n");
  await waitFor(
    "the screen to apply the output",
    async () => (screenForTest(session.sessionId, session.incarnation) ?? "").includes("LAG_BEFORE"),
    15_000,
  );
  flushScreens();
  expect(snapshotOf(session.sessionId, session.incarnation)?.data).toContain("LAG_BEFORE");
  expect(hub.dirty).toBe(false);

  // Received but not applied yet: the flush stores the screen as it stands and leaves it dirty, so
  // the next write carries the rest. Clearing it here left the store stale until the shell printed
  // again.
  receive(hub, "LAG_AFTER\r\n");
  flushScreens();
  expect(snapshotOf(session.sessionId, session.incarnation)?.data).not.toContain("LAG_AFTER");
  expect(hub.dirty).toBe(true);

  await waitFor(
    "the screen to apply the late bytes",
    async () => (screenForTest(session.sessionId, session.incarnation) ?? "").includes("LAG_AFTER"),
    15_000,
  );
  flushScreens();
  expect(snapshotOf(session.sessionId, session.incarnation)?.data).toContain("LAG_AFTER");
  expect(hub.dirty).toBe(false); // caught up: the write that covers every byte clears it
}, 60_000);

test("a screen that has not drawn its bytes yet is not mistaken for an empty one", async () => {
  // A silent session: its screen serializes to "" until something is applied. A stored entry
  // stands in for the deep screen a restart seeds, which the screen has not parsed yet either.
  const session = await openShell("HUB-UNDRAWN", { cols: 80, rows: 24 }, ["sleep", "60"]);
  const hub = await hubOf(session);
  setSnapshot(session.sessionId, session.incarnation, "STORED-SCREEN", hub.received);

  // An empty serialize of a screen still applying its bytes is not a genuinely empty screen: the
  // flush must keep the stored entry rather than forget it, and leave the screen dirty.
  receive(hub, "UNDRAWN_MARK\r\n");
  flushScreens();
  expect(snapshotOf(session.sessionId, session.incarnation)?.data).toBe("STORED-SCREEN");
  expect(hub.dirty).toBe(true);

  await waitFor(
    "the screen to apply the bytes",
    async () => (screenForTest(session.sessionId, session.incarnation) ?? "").includes("UNDRAWN_MARK"),
    15_000,
  );
  flushScreens();
  expect(snapshotOf(session.sessionId, session.incarnation)?.data).toContain("UNDRAWN_MARK");
  expect(hub.dirty).toBe(false);
}, 60_000);

/** What a read of the session answers, as the application asks for it. */
const read = async (
  session: { sessionId: string; incarnation: number },
  scrollback = 0,
): Promise<ScreenText | undefined> => {
  const info = (await (await workerClient(LOCAL_WORKER)).list()).find(
    (entry) => entry.id === session.sessionId,
  )!;
  return readScreen({ ...info, worker: LOCAL_WORKER }, scrollback, () => false);
};

test("a read answers the rows as drawn, with the scrollback asked for, and leaves the page attached", async () => {
  const session = await openShell("HUB-READ", { cols: 20, rows: 4 }, ["sleep", "60"]);
  const page = collector();
  session.attach(page.send, page.snapshot, page.onStop);
  await waitFor("the snapshot", async () => page.snapshots.length > 0, 25_000);
  const hub = await hubOf(session);
  // A line that wraps at 20 columns, wide characters, colour, and trailing spaces.
  receive(hub, "one\r\ntwo\r\nabcdefghijklmnopqrstuvwxyz\r\n\x1b[31m日本\x1b[0m ok   \r\n");

  // Not waited for: the read itself waits until what was received is applied.
  expect(await read(session)).toEqual({
    cols: 20,
    rows: 4,
    scrollback: [],
    screen: ["abcdefghijklmnopqrst", "uvwxyz", "日本 ok"],
    scrollbackRows: 2,
  });
  expect((await read(session, 1))?.scrollback).toEqual(["two"]);
  expect((await read(session, 100))?.scrollback).toEqual(["one", "two"]);

  // A full-screen program's screen is the one on show, and it has no scrollback.
  receive(hub, "\x1b[?1049h\x1b[Hfull screen");
  expect(await read(session, 100)).toMatchObject({ scrollback: [], screen: ["full screen"] });

  expect(page.stops).toEqual([]);
  expect(hub.subscribers.size).toBe(1);
  expect(hubStats().serves).toBe(1);
}, 60_000);

test("a session that ended still reads as what it last showed", async () => {
  const session = await openShell("HUB-READ-ENDED", { cols: 40, rows: 5 }, [
    "sh",
    "-c",
    "read line; seq 1 10; echo LAST_WORDS; exit 3",
  ]);
  const page = collector();
  session.attach(page.send, page.snapshot, page.onStop);
  await waitFor("the snapshot", async () => page.snapshots.length > 0, 25_000);
  session.write("\r");
  await waitFor("the session to end", async () => page.stops.length > 0, 25_000);
  expect(hubStats().hubs).toBe(0);
  // The output that came with the exit reached the page too.
  expect(saw(page, "LAST_WORDS")).toBe(true);

  const last = await read(session, 2);
  expect(last).toMatchObject({ cols: 40, rows: 5, screen: ["8", "9", "10", "LAST_WORDS"] });
  expect(last?.scrollback).toEqual(["6", "7"]);
  // Reading it brought no screen back.
  expect(hubStats().hubs).toBe(0);

  // A server that restarted has nothing to show for it, and says so rather than an empty screen.
  closeAttachments();
  expect(await read(session)).toBeUndefined();
}, 60_000);

test("a read after a restart rebuilds the screen at the grid it was stored with", async () => {
  const session = await openShell("HUB-READ-GRID", { cols: 33, rows: 7 }, [
    "sh",
    "-c",
    "echo GRID_MARK; sleep 60",
  ]);
  const key = { sessionId: session.sessionId, incarnation: session.incarnation };
  await waitFor(
    "the output",
    async () => (screenForTest(key.sessionId, key.incarnation) ?? "").includes("GRID_MARK"),
    25_000,
  );
  flushScreens();
  closeAttachments();
  expect(hubStats().hubs).toBe(0);
  expect(await read(key)).toMatchObject({ cols: 33, rows: 7, screen: ["GRID_MARK"] });
  expect(hubStats().reprints).toBe(0);
}, 60_000);

test("a hub that lost its host is not read as an ended session", async () => {
  const session = await openShell("HUB-READ-LOST", { cols: 80, rows: 24 }, [
    "sh",
    "-c",
    "echo BEFORE; read line; echo AFTER; sleep 60",
  ]);
  await hubOf(session);
  // Only the connection goes; the host and its shell live on.
  const client = await workerClient(LOCAL_WORKER);
  client.close();
  await waitFor("the hub to be reaped", async () => hubStats().hubs === 0, 15_000);
  await (await workerClient(LOCAL_WORKER)).write(session.sessionId, "\r");
  await waitFor(
    "the later output",
    async () => (await read(session))?.screen.includes("AFTER") === true,
    25_000,
  );
}, 60_000);
