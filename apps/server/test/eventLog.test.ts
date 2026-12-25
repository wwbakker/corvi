import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { appendFile, mkdir, readdir, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";

import type { EventLogPageDto, LoggedEventDto } from "@corvi/contracts/event-log";
import type { SessionInfo } from "@corvi/terminal-host/protocol";

import { createChange, readChange } from "../src/change/server/index.ts";
import { patchChange } from "../src/change/routes.ts";
import { eventLogRoutes } from "../src/event-log/routes.ts";
import { alreadyRecorded, recordEnded } from "../src/event-log/server/ended.ts";
import { noticeFor } from "../src/event-log/server/notify.ts";
import { eventsWritten, recordEvent } from "../src/event-log/server/record.ts";
import { appendEvent, eventsDirectory, pruneEvents, readEvents } from "../src/event-log/server/store.ts";
import { createFeedback } from "../src/feedback/server/store.ts";
import {
  captureErrors,
  routeFetchOf,
  runEffect,
  testTempDir,
  useOwnChangeRoot,
  withEnv,
  withRuntimeConfig,
} from "./helpers.ts";

/** The event log: what is written, what a read answers, and what an event says to the user. That a
 * running server records without a page is `terminalStatus.test.ts`'s. */
let tmp: string;
const stateBefore = process.env.XDG_STATE_HOME;

beforeAll(async () => {
  tmp = await useOwnChangeRoot("event-log");
});

beforeEach(async () => {
  await eventsWritten();
  process.env.XDG_STATE_HOME = await testTempDir("event-log-state");
});

afterAll(async () => {
  await eventsWritten();
  if (stateBefore === undefined) delete process.env.XDG_STATE_HOME;
  else process.env.XDG_STATE_HOME = stateBefore;
  await rm(tmp, { recursive: true, force: true });
});

const everything = { matches: () => true, limit: 100 };
const logged = async (): Promise<readonly LoggedEventDto[]> => {
  await eventsWritten();
  return (await readEvents(eventsDirectory(), everything)).events;
};

const event = (id: string, more: Partial<LoggedEventDto> = {}): LoggedEventDto => ({
  id,
  at: "2026-12-19T10:00:00.000Z",
  kind: "terminal.opened",
  title: id,
  ...more,
});

const get = routeFetchOf(eventLogRoutes);
const page = async (query: string): Promise<EventLogPageDto> =>
  (await (await get(`/api/event-log${query}`)).json()) as EventLogPageDto;

test("pages go back over the days, newest first, until the log ends", async () => {
  const directory = eventsDirectory();
  for (const [id, day] of [
    ["a", "17"],
    ["b", "17"],
    ["c", "18"],
    ["d", "19"],
    ["e", "19"],
  ] as const)
    await appendEvent(directory, event(id), new Date(`2026-12-${day}T12:00:00Z`));

  const first = await page("?limit=2");
  expect(first.events.map((one) => one.id)).toEqual(["e", "d"]);
  const second = await page(`?limit=2&before=${first.older}`);
  expect(second.events.map((one) => one.id)).toEqual(["c", "b"]);
  const last = await page(`?limit=2&before=${second.older}`);
  expect(last.events.map((one) => one.id)).toEqual(["a"]);
  expect(last.older).toBeUndefined();
  // A page that ends exactly with the log has no older one either.
  expect((await page("?limit=5")).older).toBeUndefined();
});

test("a read filters by change, kind and workspace, and refuses what it does not know", async () => {
  await withRuntimeConfig(
    {
      workspaces: [
        { id: "one", name: "One" },
        { id: "two", name: "Two" },
      ],
    },
    async () => {
      const directory = eventsDirectory();
      await appendEvent(directory, event("mine", { workspace: "one", change: "A" }));
      await appendEvent(directory, event("theirs", { workspace: "two", change: "B" }));
      await appendEvent(directory, event("server", { kind: "server.started" }));

      const ids = async (query: string): Promise<string[]> => (await page(query)).events.map((one) => one.id);
      expect(await ids("?workspace=one")).toEqual(["server", "mine"]);
      expect(await ids("?change=B")).toEqual(["theirs"]);
      expect(await ids("?kind=server.started&kind=change.created")).toEqual(["server"]);
      for (const bad of ["?kind=nonsense", "?limit=0", "?limit=9999", "?before=yesterday"])
        expect((await get(`/api/event-log${bad}`)).status).toBe(400);
    },
  );
});

test("a line that does not read is skipped, and an event recorded twice is shown once", async () => {
  const directory = eventsDirectory();
  const now = new Date();
  await appendEvent(directory, event("a"), now);
  const file = join(directory, (await readdir(directory))[0]!);
  await appendFile(file, '{"id":"cut o\n{"id":"n","at":"x","kind":"from.a.newer.corvi","title":"n"}\n');
  await appendEvent(directory, event("b"), now);
  await appendEvent(directory, event("a"), now);
  expect((await logged()).map((one) => one.id)).toEqual(["b", "a"]);
  // It can quote an agent, so only the user reads it.
  expect((await stat(file)).mode & 0o777).toBe(0o600);
});

test("days older than the log keeps are removed, and nothing else in the directory is", async () => {
  const directory = eventsDirectory();
  await appendEvent(directory, event("old"), new Date("2026-11-18T12:00:00Z"));
  await appendEvent(directory, event("kept"), new Date("2026-11-19T12:00:00Z"));
  await writeFile(join(directory, "notes.txt"), "mine");
  await pruneEvents(directory, new Date("2026-12-19T12:00:00Z"));
  expect((await readdir(directory)).sort()).toEqual(["2026-11-19.jsonl", "notes.txt"]);
});

test("creating and moving a change are logged with its workspace; a rename is not", async () => {
  await runEffect(
    createChange({ id: "LOG-1", title: "Log me", state: "Ideation", checkouts: [], extensions: {} }),
  );
  const change = (await runEffect(readChange("LOG-1")))!;
  const moved = await runEffect(patchChange(change, { state: "Verification" }));
  await runEffect(patchChange(moved, { title: "Renamed" }));
  const events = (await logged()).filter((one) => one.change === "LOG-1");
  expect(events.map(({ kind, title }) => ({ kind, title }))).toEqual([
    { kind: "change.phase", title: "Moved from Ideation to Verification" },
    { kind: "change.created", title: "Log me was created" },
  ]);
  expect(events.every((one) => one.workspace !== undefined)).toBe(true);
});

test("feedback is logged once, with who wrote it", async () => {
  await withEnv({ CORVI_WORKSPACES_DATA: join(tmp, "workspaces") }, () =>
    runEffect(
      createFeedback({
        description: "The tab jumps",
        source: "agent",
        metadata: { workspace: "default", repositories: [], agent: "claude" },
      }),
    ),
  );
  expect(await logged()).toMatchObject([
    {
      kind: "feedback.created",
      workspace: "default",
      title: "Feedback from claude",
      detail: "The tab jumps",
    },
  ]);
});

test("a log that cannot be written fails nothing but itself", async () => {
  // A file where the directory should be.
  await mkdir(join(eventsDirectory(), ".."), { recursive: true });
  await writeFile(eventsDirectory(), "");
  using errors = captureErrors();
  recordEvent({ kind: "terminal.opened", title: "lost" });
  await eventsWritten();
  expect(errors.lines).toHaveLength(1);
  expect(errors.lines[0]).toContain("could not record the event terminal.opened");
  await rm(eventsDirectory());
  recordEvent({ kind: "terminal.opened", title: "kept" });
  expect((await logged()).map((one) => one.title)).toEqual(["kept"]);
});

const session = (id: string, more: Partial<SessionInfo> = {}): SessionInfo => ({
  id,
  incarnation: 1,
  cwd: "/",
  pid: 1,
  createdAt: "2026-12-19T09:00:00.000Z",
  alive: false,
  lastSeq: 0,
  exitCode: 0,
  exitedAt: "2026-12-19T10:00:00.000Z",
  metadata: { change: "LOG-2", window: "w" },
  ...more,
});

test("an ended terminal is logged once, at the time it ended and with how", async () => {
  const known = new Set<string>();
  const sessions = [
    session("shell"),
    session("live", { alive: true }),
    session("nobody", { metadata: {} }),
    session("tests", { exitCode: 2, metadata: { change: "LOG-2", window: "t", script: "Tests" } }),
    session("closed", {
      exitCode: 0,
      signal: 1,
      metadata: { change: "LOG-2", window: "c", agent: "claude" },
    }),
  ];
  recordEnded(sessions, known);
  recordEnded(sessions, known);
  expect((await logged()).toReversed().map(({ kind, title, at }) => ({ kind, title, at }))).toEqual([
    { kind: "terminal.ended", title: "A terminal ended", at: "2026-12-19T10:00:00.000Z" },
    { kind: "script.ended", title: 'Script "Tests" ended with exit code 2', at: "2026-12-19T10:00:00.000Z" },
    { kind: "terminal.ended", title: "A claude terminal was stopped", at: "2026-12-19T10:00:00.000Z" },
  ]);
});

test("a restarted server records only the terminals that ended while it was down", async () => {
  const directory = eventsDirectory();
  const before = session("before");
  // The first log ever: what ended before it is not news.
  const first = await alreadyRecorded(directory, async () => [before]);
  recordEnded([before, session("seen")], first);
  expect((await logged()).map((one) => one.window)).toEqual(["w"]);

  const known = await alreadyRecorded(directory, async () => []);
  recordEnded([session("seen"), session("down", { metadata: { change: "LOG-2", window: "d" } })], known);
  expect((await logged()).map((one) => one.window)).toEqual(["d", "w"]);
});

test("a kind notifies as its workspace says, then the global setting, then as it always did", async () => {
  const facts = { label: "Claude", change: "LOG-3", window: "w" };
  const levels = (workspace?: string): unknown[] =>
    (["agent.done", "agent.input", "change.created"] as const).map((kind) => {
      const notice = noticeFor(kind, workspace, facts);
      return notice === undefined ? "nothing" : [notice.level, notice.sound];
    });
  await withRuntimeConfig(
    {
      notifications: { "agent.done": "silent", "change.created": "toast" },
      workspaces: [
        { id: "plain", name: "Plain" },
        {
          id: "own",
          name: "Own",
          settings: {
            notifications: { "agent.done": "off", "agent.input": "nonsense", "change.created": "nonsense" },
          },
        },
        { id: "quiet", name: "Quiet", settings: { notificationSound: false } },
      ],
    },
    () => {
      expect(levels("plain")).toEqual([
        ["silent", false],
        ["sound", true],
        ["toast", false],
      ]);
      expect(levels()).toEqual(levels("plain"));
      // A level Corvi does not know is not set.
      expect(levels("own")).toEqual(["nothing", ["sound", true], ["toast", false]]);
      // The workspace's own sound setting counts, not only the global one.
      expect(levels("quiet")).toEqual([
        ["silent", false],
        ["sound", false],
        ["toast", false],
      ]);
    },
  );
  await withRuntimeConfig({ notifications: {} }, () =>
    expect(levels()).toEqual([["sound", true], ["sound", true], "nothing"]),
  );
});
