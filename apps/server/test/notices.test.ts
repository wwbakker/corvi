import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { type Duration, Effect } from "effect";

import type { LoggedEventDto, NoticeDto } from "@corvi/contracts/event-log";

import { announce, type MissedNotice, notices, sendNotice, watchState } from "../src/capabilities/bus.ts";
import { forgetDesk, isAtDesk, lastUse, reportUse } from "../src/capabilities/desk.ts";
import { missedNotices, noticesFor, type WindowsNow } from "../src/event-log/server/missed.ts";
import { recordEvent } from "../src/event-log/server/record.ts";
import { appendEvent, eventsDirectory } from "../src/event-log/server/store.ts";
import type { PresentedWindow } from "../src/terminals/server/index.ts";
import { runEffect, testTempDir, useOwnChangeRoot, waitFor, withRuntimeConfig } from "./helpers.ts";

/** The stream of notices a phone follows: what it carries, and what it tells after a connection that
 * was lost. That an agent's report ends up on it is `cliStatus.test.ts`'s. */
let tmp: string;
const stateBefore = process.env.XDG_STATE_HOME;

beforeAll(async () => {
  tmp = await useOwnChangeRoot("notices");
  process.env.XDG_STATE_HOME = await testTempDir("notices-state");
});

afterAll(async () => {
  if (stateBefore === undefined) delete process.env.XDG_STATE_HOME;
  else process.env.XDG_STATE_HOME = stateBefore;
  await rm(tmp, { recursive: true, force: true });
});

afterEach(forgetDesk);

const notice = (label: string, more: Partial<NoticeDto> = {}): NoticeDto => ({
  kind: "agent.done",
  level: "sound",
  label,
  sound: true,
  ...more,
});

type Block = { readonly event?: string; readonly id?: string; readonly data?: string };

const blockOf = (text: string): Block =>
  Object.fromEntries(
    text.split("\n").map((line) => [line.split(": ")[0], line.split(": ").slice(1).join(": ")]),
  );

type Missed = (since: Date) => readonly MissedNotice[];

/** Follow the stream as a phone that was last given `lastId`. */
const follow = async (
  lastId?: string,
  missed: Missed = () => [],
  heartbeat?: Duration.Input,
): Promise<{ readonly blocks: Block[]; readonly hangUp: () => void }> => {
  const aborter = new AbortController();
  const request = new Request("http://corvi/api/notices", {
    signal: aborter.signal,
    ...(lastId === undefined ? {} : { headers: { "last-event-id": lastId } }),
  });
  const response = await runEffect(notices(request, (since) => Effect.sync(() => missed(since)), heartbeat));
  const blocks: Block[] = [];
  void (async () => {
    let rest = "";
    for await (const chunk of response.body!.pipeThrough(new TextDecoderStream())) {
      const parts = (rest + chunk).split("\n\n");
      rest = parts.pop()!;
      blocks.push(...parts.map(blockOf));
    }
  })();
  await waitFor("the stream to open", async () => blocks.some((block) => block.event === "open"));
  return { blocks, hangUp: () => aborter.abort() };
};

/** An event log that is read as the real one is: only what happened after the time asked for. */
const logOf =
  (events: readonly MissedNotice[]): Missed =>
  (since) =>
    events.filter((event) => event.at > since.getTime());

const pings = async (blocks: readonly Block[], count = 2): Promise<void> => {
  const seen = blocks.length;
  await waitFor("some pings", async () => blocks.length >= seen + count);
};

const labels = (blocks: readonly Block[]): string[] =>
  blocks
    .filter((block) => block.event === "notify")
    .map((block) => (JSON.parse(block.data!) as NoticeDto).label);

test("the stream carries the notices that leave Corvi's window, and nothing else", async () => {
  const { blocks, hangUp } = await follow();
  try {
    // It is a listener like a page: the windows are watched while only a phone is connected.
    expect(watchState()).toEqual({ listeners: 1, watching: true });
    announce("changes");
    sendNotice(notice("In the page only", { level: "toast", sound: false }));
    sendNotice(notice("Quiet", { level: "silent", sound: false }));
    sendNotice(notice("Loud"));
    await waitFor("the notices", async () => labels(blocks).includes("Loud"));
    expect(blocks.map((block) => block.event)).toEqual(["open", "notify", "notify"]);
    expect(labels(blocks)).toEqual(["Quiet", "Loud"]);
    expect(blocks.every((block) => !Number.isNaN(Date.parse(block.id!.split(" ")[0]!)))).toBe(true);
  } finally {
    hangUp();
  }
  expect(watchState()).toEqual({ listeners: 0, watching: false });
});

test("a client that names the last id it saw is told what it missed, before anything else", async () => {
  const asked: string[] = [];
  const at = Date.parse("2026-12-26T10:00:01.000Z");
  const missed: Missed = (since) => {
    asked.push(since.toISOString());
    return [
      { at, notice: notice("Missed") },
      { at, notice: notice("In the page only", { level: "toast" }) },
    ];
  };
  const back = await follow("2026-12-26T10:00:00.000Z", missed);
  back.hangUp();
  expect(asked).toEqual(["2026-12-26T10:00:00.000Z"]);
  expect(back.blocks.map((block) => block.event)).toEqual(["notify", "open"]);
  expect(labels(back.blocks)).toEqual(["Missed"]);
  // A connection lost right after the first of several is told of the others: the time stays.
  expect(back.blocks[0]!.id).toStartWith("2026-12-26T10:00:00.000Z ");

  // The first time, and with an id that is no time, there is nothing it can have missed.
  const before = Date.now();
  for (const id of [undefined, "nonsense"]) (await follow(id, missed)).hangUp();
  expect(asked.slice(1).every((since) => Date.parse(since) >= before)).toBe(true);
});

test("a notice that reaches the log after a ping is told at the next, or to the next connection", async () => {
  const events: MissedNotice[] = [];
  const { blocks, hangUp } = await follow(undefined, logOf(events), "20 millis");
  await pings(blocks);
  // It happened before the pings, and was written after them.
  const id = blocks.at(-1)!.id;
  events.push({ at: Date.now() - 1, notice: notice("Late") });
  await waitFor("the notice", async () => labels(blocks).length > 0);
  hangUp();
  const again = await follow(id, logOf(events));
  again.hangUp();
  expect(labels(again.blocks)).toEqual(["Late"]);
});

test("what was told is not told again, by the log, the watch, or to the next connection", async () => {
  const asks = notice("Asks", { kind: "agent.input", change: "A", window: "w" });
  const events: MissedNotice[] = [{ at: Date.now() - 1, notice: asks }];
  // The watch finds what the log told a moment before; the log holds what was sent at once.
  const start = new Date(Date.now() - 1000).toISOString();
  const first = await follow(start, logOf(events), "20 millis");
  sendNotice(asks);
  const live = notice("Loud", { change: "A", window: "other" });
  sendNotice(live);
  events.push({ at: Date.now() - 1, notice: { ...live, label: "Loud, by another name" } });
  await pings(first.blocks);
  first.hangUp();
  expect(labels(first.blocks)).toEqual(["Asks", "Loud"]);

  const second = await follow(first.blocks.at(-1)!.id, logOf(events), "20 millis");
  await pings(second.blocks);
  expect(labels(second.blocks)).toEqual([]);
  // The same window, later: that is news.
  events.push({ at: Date.now() + 1, notice: { ...asks, label: "Asks again" } });
  await waitFor("the news", async () => labels(second.blocks).length > 0);
  second.hangUp();
  expect(labels(second.blocks)).toEqual(["Asks again"]);
});

const ago = (minutes: number): number => Date.now() - minutes * 60_000;

test("a page in use is someone at the desk, until it is left or nothing is touched", () => {
  expect(isAtDesk()).toBe(false);
  reportUse({ page: "a", using: true });
  expect(isAtDesk()).toBe(true);
  // To another Corvi window: the one that is left can say so after the other's first use.
  reportUse({ page: "b", using: true });
  reportUse({ page: "a", using: false });
  expect(isAtDesk()).toBe(true);
  reportUse({ page: "b", using: false });
  expect(isAtDesk()).toBe(false);
  reportUse({ page: "b", using: true }, ago(1));
  expect(isAtDesk()).toBe(true);
  reportUse({ page: "b", using: true }, ago(3));
  expect(isAtDesk()).toBe(false);

  // A screen lock takes the focus long after the user went, which is no use.
  const used = ago(1);
  reportUse({ page: "b", using: true }, used);
  reportUse({ page: "b", using: false });
  expect(isAtDesk()).toBe(false);
  expect(lastUse()).toBe(used);
});

test("a notice waits while someone is at the desk, and comes when they turn out to have gone", async () => {
  // They touched Corvi last a minute ago, and may still be there.
  reportUse({ page: "a", using: true }, ago(1));
  const events: MissedNotice[] = [];
  const { blocks, hangUp } = await follow(undefined, logOf(events), "20 millis");
  try {
    const held = notice("Held back", { change: "A", window: "w" });
    events.push({ at: Date.now(), notice: held });
    sendNotice(held);
    await pings(blocks);
    expect(labels(blocks)).toEqual([]);
    // The id says nothing of it: a connection lost now is told of it again.
    expect(new Set(blocks.map((block) => block.id)).size).toBe(1);

    // Two minutes without a touch.
    reportUse({ page: "a", using: true }, ago(2));
    // The next one comes at once, and the ping tells the one before it only.
    const next = notice("Next", { change: "A", window: "other" });
    events.push({ at: Date.now(), notice: next });
    sendNotice(next);
    await waitFor("the notice", async () => labels(blocks).includes("Held back"));
    await pings(blocks);
    expect(labels(blocks).toSorted()).toEqual(["Held back", "Next"]);
  } finally {
    hangUp();
  }
});

test("what notified before the last use of Corvi was seen there", async () => {
  const asked: number[] = [];
  const missed: Missed = (since) => {
    asked.push(since.getTime());
    return [];
  };
  const left = ago(5);
  reportUse({ page: "a", using: true }, left);
  (await follow(new Date(ago(30)).toISOString(), missed)).hangUp();
  const later = ago(3);
  (await follow(new Date(later).toISOString(), missed)).hangUp();
  expect(asked).toEqual([left, later]);

  // Back at the desk: not told, and the client keeps the time it has.
  reportUse({ page: "a", using: true });
  const { blocks, hangUp } = await follow(new Date(later).toISOString(), missed);
  hangUp();
  expect(asked).toHaveLength(2);
  expect(blocks.map((block) => block.id)).toEqual([new Date(later).toISOString()]);
  // Gone to another window: a notice comes at once.
  reportUse({ page: "a", using: false });
  const away = await follow();
  sendNotice(notice("At once"));
  await waitFor("the notice", async () => labels(away.blocks).length > 0);
  away.hangUp();
});

const window = (id: string, more: Partial<PresentedWindow> = {}): PresentedWindow =>
  ({ id, label: id, agent: true, attention: true, ...more }) as PresentedWindow;

const event = (kind: LoggedEventDto["kind"], more: Partial<LoggedEventDto> = {}): LoggedEventDto => ({
  id: crypto.randomUUID(),
  at: "2026-12-26T10:00:00.000Z",
  kind,
  title: kind,
  change: "A",
  ...more,
});

test("a window is told of as it is now, once, and not at all when it no longer waits", async () => {
  const now: WindowsNow = {
    windows: {
      A: [
        window("asks", { attentionReason: "input", note: "May I?" }),
        window("busy", { attention: false }),
        window("tests", { agent: false }),
      ],
    },
    ended: [{ session: "s#1", change: "A", window: "gone-well", label: "Build" }],
    projects: [
      { workspace: "work", project: "notes", windows: [window("writes", { attentionReason: "done" })] },
      {
        workspace: "work",
        project: "notes",
        orchestrator: true,
        windows: [
          window("picks", { attentionReason: "input" }),
          window("idles", { attentionReason: "done" }),
        ],
      },
    ],
  };
  await withRuntimeConfig({ notifications: { "question.asked": "silent" } }, () => {
    // Newest first, as the log is read.
    const told = noticesFor(
      [
        event("question.asked", { title: "Which store?" }),
        event("agent.input", { window: "asks" }),
        event("agent.done", { window: "asks" }),
        event("agent.done", { window: "busy" }),
        event("agent.done", { window: "closed" }),
        event("script.ended", { window: "tests" }),
        event("script.ended", { window: "gone-well" }),
        event("script.ended", { window: "never-announced" }),
        // A project's agent, whose event names no change.
        {
          ...event("agent.done", { window: "writes", workspace: "work", project: "notes" }),
          change: undefined,
        },
        // Its orchestrator's: told of when it asks, and not when a turn of it is done.
        ...["picks", "idles"].map((id) => ({
          ...event("agent.input", { window: id, workspace: "work", project: "notes", orchestrator: true }),
          change: undefined,
        })),
        event("change.created"),
      ],
      now,
    );
    expect(
      told.map(({ notice: { kind, change, workspace, project, orchestrator, label, note } }) => ({
        kind,
        of: change ?? [workspace, project, ...(orchestrator === true ? ["orchestrator"] : [])].join("/"),
        label,
        note,
      })),
    ).toEqual([
      { kind: "agent.input", of: "work/notes/orchestrator", label: "picks", note: undefined },
      { kind: "agent.done", of: "work/notes", label: "writes", note: undefined },
      { kind: "script.ended", of: "A", label: "Build", note: "finished with exit code 0" },
      { kind: "script.ended", of: "A", label: "tests", note: undefined },
      { kind: "agent.input", of: "A", label: "asks", note: "May I?" },
      { kind: "question.asked", of: "A", label: "Which store?", note: undefined },
    ]);
  });
});

test("a question tells of itself with a sound, until a setting says otherwise", async () => {
  const asked = [event("question.asked", { title: "1 question asked" })];
  const told = (): readonly MissedNotice[] => noticesFor(asked, { windows: {}, ended: [], projects: [] });
  await withRuntimeConfig({}, () => {
    expect(told().map(({ notice: { level, sound } }) => ({ level, sound }))).toEqual([
      { level: "sound", sound: true },
    ]);
  });
  await withRuntimeConfig({ notifications: { "question.asked": "off" } }, () => expect(told()).toEqual([]));
});

test("only what happened after the last id is missed, and an hour back at most", async () => {
  const at = (minutesAgo: number): string => new Date(Date.now() - minutesAgo * 60_000).toISOString();
  await withRuntimeConfig({ notifications: { "question.asked": "sound" } }, async () => {
    for (const minutes of [180, 50, 20, 5])
      await appendEvent(
        eventsDirectory(),
        event("question.asked", { at: at(minutes), title: `${minutes} minutes ago` }),
      );
    const missedSince = async (minutes: number): Promise<string[]> =>
      (await runEffect(missedNotices(new Date(at(minutes))))).map((one) => one.notice.label);
    expect(await missedSince(30)).toEqual(["20 minutes ago", "5 minutes ago"]);
    expect(await missedSince(600)).toEqual(["50 minutes ago", "20 minutes ago", "5 minutes ago"]);
    expect(await missedSince(1)).toEqual([]);
  });
});

test("an event that was recorded a moment ago is not missed, though it is still being written", async () => {
  await withRuntimeConfig({ notifications: { "question.asked": "sound" } }, async () => {
    const before = new Date(Date.now() - 1000);
    for (let one = 1; one <= 5; one++) recordEvent({ kind: "question.asked", title: `just now ${one}` });
    const missed = await runEffect(missedNotices(before));
    expect(missed.map(({ notice: { label } }) => label)).toContain("just now 5");
  });
});
