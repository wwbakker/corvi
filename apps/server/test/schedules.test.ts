import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Effect, Result } from "effect";

import type { ScheduleDto, ScheduleListDto } from "@corvi/contracts/schedules";

import { lookAt, type Look } from "../src/schedules/server/due.ts";
import { parseSchedule } from "../src/schedules/server/file.ts";
import {
  claimRun,
  endStandingRuns,
  forgetOthers,
  lastStarted,
  noteChange,
  readState,
  releaseRun,
  updateState,
  withRun,
  type ScheduleRef,
} from "../src/schedules/server/state.ts";
import { schedulesRoutes } from "../src/schedules/routes.ts";
import { rememberEnv, routeFetchOf, testTempDir, useOwnConfig } from "./helpers.ts";

/** Schedules without running one: the file, when it is due, what is remembered, and the routes. What a
 * run makes is `tests/integration/app/schedules.test.ts`. */

const text = (fields: string, body = "Update the dependencies."): string => `---\n${fields}\n---\n${body}\n`;

const reasonsOf = (file: string): string => {
  const read = parseSchedule(file);
  return Result.isFailure(read) ? read.failure.join("; ") : "";
};

test("a schedule's file says when, and its text what to do", () => {
  const read = parseSchedule(
    text(
      "title: Update\ncron: 0 9 * * 1\ntimezone: Europe/Amsterdam\nwaitForSlot: true\nagent: standing\nmine: kept",
    ),
  );
  expect(Result.getOrThrow(read)).toEqual({
    title: "Update",
    cron: "0 9 * * 1",
    timezone: "Europe/Amsterdam",
    waitForSlot: true,
    agent: "standing",
    enabled: true,
    text: "Update the dependencies.",
  });
});

test("a file that is no schedule says everything that is wrong with it", () => {
  expect(reasonsOf("just text")).toContain("no frontmatter");
  // YAML takes a leading * for an alias.
  expect(reasonsOf(text("title: A\ncron: * * * * *"))).toContain("needs quotes");
  expect(reasonsOf(text("cron: 0 9 * * 1"))).toBe("title: required");
  expect(reasonsOf(text("title: A"))).toContain("cron: required");
  expect(reasonsOf(text("title: A\ncron: 0 9 * * 1", ""))).toContain("the text is empty");
  expect(reasonsOf(text("title: A\ncron: 0 9 * * 1\nenabled: 'no'"))).toContain(
    "enabled: must be true or false",
  );
  expect(reasonsOf(text("title: A\ncron: 0 9 * * 1\nwaitForSlot: maybe"))).toContain(
    "waitForSlot: must be true or false",
  );
  expect(reasonsOf(text("title: A\ncron: 0 9 * * 1\nagent: mine"))).toContain(
    "agent: must be new or standing",
  );
  expect(reasonsOf(text("title: A\ncron: 0 9 * * 1\ntimezone: Nope/Zone"))).toContain(
    '"Nope/Zone" is not a time zone',
  );
  expect(reasonsOf("---\n- title\n---\nDo it.\n")).toContain("no frontmatter");
  expect(reasonsOf(text("title: A\ncron: true"))).toBe("cron: must be text");
  // Six fields would be seconds.
  expect(reasonsOf(text("title: A\ncron: 0 0 9 * * 1"))).toContain("five fields");
  expect(reasonsOf(text("title: A\ncron: 0 25 * * 1"))).toContain("cron: ");
  expect(reasonsOf(text("title: A\ncron: 0 9 31 2 *"))).toContain("this day never comes");
});

const mondays = { cron: "0 9 * * 1", timezone: "UTC" };
const counting = (since: string): { timing: string; since: string } => ({ timing: "0 9 * * 1 UTC", since });
const dueAt = (look: Look): string | undefined => (look._tag === "Due" ? look.at.toISOString() : undefined);

test("a schedule counts from when it is first seen, then runs at its times", () => {
  const seen = new Date("2026-12-27T12:00:00Z");
  expect(lookAt(mondays, true, undefined, seen)).toEqual({
    _tag: "CountFrom",
    counting: counting("2026-12-27T12:00:00.000Z"),
  });
  const since = counting(seen.toISOString());
  expect(lookAt(mondays, true, since, new Date("2026-12-28T08:59:59Z"))._tag).toBe("Nothing");
  expect(dueAt(lookAt(mondays, true, since, new Date("2026-12-28T09:00:20Z")))).toBe(
    "2026-12-28T09:00:00.000Z",
  );
  // Once it ran for that time, not again.
  const ran = counting("2026-12-28T09:00:00.000Z");
  expect(lookAt(mondays, true, ran, new Date("2026-12-28T09:00:50Z"))._tag).toBe("Nothing");
});

test("however many times were missed, one run makes up for them", () => {
  const since = counting("2026-12-01T00:00:00.000Z");
  expect(dueAt(lookAt(mondays, true, since, new Date("2026-12-30T10:00:00Z")))).toBe(
    "2026-12-28T09:00:00.000Z",
  );
});

test("another timing, turning it on again and leaving the archive count from that moment", () => {
  const since = counting("2026-12-01T00:00:00.000Z");
  const now = new Date("2026-12-30T10:00:00Z");
  expect(lookAt({ ...mondays, cron: "0 8 * * 1" }, true, since, now)).toEqual({
    _tag: "CountFrom",
    counting: { timing: "0 8 * * 1 UTC", since: now.toISOString() },
  });
  const off = lookAt(mondays, false, since, now);
  expect(off).toEqual({ _tag: "CountFrom", counting: { timing: "off", since: now.toISOString() } });
  if (off._tag !== "CountFrom") throw new Error("it was turned off");
  const later = new Date("2027-01-20T10:00:00Z");
  expect(lookAt(mondays, false, off.counting, later)._tag).toBe("Nothing");
  expect(lookAt(mondays, true, off.counting, later)).toEqual({
    _tag: "CountFrom",
    counting: counting(later.toISOString()),
  });
});

test("a time stays the time on the clock when the clock changes", () => {
  const daily = { cron: "30 9 * * *", timezone: "Europe/Amsterdam" };
  const since = { timing: "30 9 * * * Europe/Amsterdam", since: "2026-10-24T08:00:00.000Z" };
  // Summer time ended in the night of the 25th.
  expect(dueAt(lookAt(daily, true, since, new Date("2026-10-25T08:31:00Z")))).toBe(
    "2026-10-25T08:30:00.000Z",
  );
});

test("a time the clock skips or repeats runs once that night", () => {
  const nightly = { cron: "30 2 * * *", timezone: "Europe/Amsterdam" };
  const runsBetween = (from: string, until: string): readonly string[] => {
    const runs: string[] = [];
    let since = from;
    for (let now = Date.parse(from); now <= Date.parse(until); now += 600_000) {
      const at = dueAt(
        lookAt(nightly, true, { timing: "30 2 * * * Europe/Amsterdam", since }, new Date(now)),
      );
      if (at === undefined) continue;
      runs.push(at);
      since = at;
    }
    return runs;
  };
  // 02:30 is not there on 28 March 2027, and there twice on 31 October.
  expect(runsBetween("2027-03-27T12:00:00.000Z", "2027-03-28T12:00:00.000Z")).toHaveLength(1);
  expect(runsBetween("2027-10-30T12:00:00.000Z", "2027-10-31T12:00:00.000Z")).toHaveLength(1);
});

let root: string;
let config: string;
let restore: () => void;
beforeAll(async () => {
  restore = rememberEnv("CORVI_PROJECTS", "CORVI_WORKSPACES_DATA", "CORVI_CONFIG");
  root = await testTempDir("schedules");
  process.env.CORVI_PROJECTS = join(root, "projects");
  process.env.CORVI_WORKSPACES_DATA = join(root, "data");
  config = await useOwnConfig("schedules-config", { workspaces: [{ id: "work", name: "Work" }] });
});
afterAll(async () => {
  restore();
  await rm(root, { recursive: true, force: true });
  await rm(config, { recursive: true, force: true });
});

const ref = (schedule: string): ScheduleRef => ({ workspace: "work", project: "notes", schedule });
const stateFolder = (): string => join(root, "data", "work", "schedules", "notes");

test("a run that is due is taken once, however many servers ask", async () => {
  const at = new Date("2026-12-28T09:00:00Z");
  await Effect.runPromise(
    updateState(ref("claimed"), () => ({ ...counting("2026-12-27T00:00:00.000Z"), runs: [] })),
  );
  const claims = await Promise.all(
    Array.from({ length: 8 }, () => Effect.runPromise(claimRun(ref("claimed"), at))),
  );
  // The one that got it knows from when it counted.
  expect(claims.filter((since) => since !== undefined)).toEqual(["2026-12-27T00:00:00.000Z"]);
  expect((await Effect.runPromise(readState(ref("claimed"))))?.since).toBe(at.toISOString());

  // The next one is free again. A server that read the state before all that, and asks for the first now
  // that its claim is gone, does not get it.
  const next = new Date("2027-01-04T09:00:00Z");
  expect(await Effect.runPromise(claimRun(ref("claimed"), next))).toBe(at.toISOString());
  expect((await readdir(stateFolder())).filter((name) => name.includes("claim-"))).toHaveLength(1);
  expect(await Effect.runPromise(claimRun(ref("claimed"), at))).toBeUndefined();
});

test("a claimed run that did not happen is due again, unless the schedule was changed meanwhile", async () => {
  const at = new Date("2026-12-28T09:00:00Z");
  const since = "2026-12-27T00:00:00.000Z";
  const released = ref("released");
  await Effect.runPromise(updateState(released, () => ({ ...counting(since), runs: [] })));
  expect(await Effect.runPromise(claimRun(released, at))).toBe(since);
  await Effect.runPromise(releaseRun(released, at, since));
  expect((await Effect.runPromise(readState(released)))?.since).toBe(since);
  expect(await Effect.runPromise(claimRun(released, at))).toBe(since);

  const retimed = { timing: "0 8 * * 1 UTC", since: "2026-12-28T09:00:05.000Z", runs: [] };
  await Effect.runPromise(updateState(released, () => retimed));
  await Effect.runPromise(releaseRun(released, at, since));
  expect(await Effect.runPromise(readState(released))).toEqual(retimed);
  // Nor is a run of before that claimed any more.
  expect(await Effect.runPromise(claimRun(released, at))).toBeUndefined();
});

test("a state that does not read is a failure, and what is remembered of a deleted schedule goes", async () => {
  await mkdir(stateFolder(), { recursive: true });
  await writeFile(join(stateFolder(), "broken.json"), "{");
  await expect(Effect.runPromise(readState(ref("broken")))).rejects.toThrow(
    "could not read what is remembered",
  );
  await Effect.runPromise(forgetOthers(ref("broken"), new Set(["claimed"])));
  expect(await Effect.runPromise(readState(ref("broken")))).toBeUndefined();
  expect(await Effect.runPromise(readState(ref("claimed")))).toBeDefined();
});

test("a change made from a run's window belongs to that run, and no other session's does", async () => {
  await Effect.runPromise(
    updateState(ref("made"), (now) => withRun(now, { at: "a", outcome: "started", window: "w-1" })),
  );
  expect(await Effect.runPromise(noteChange(ref("made"), "w-1", "first"))).toBe(true);
  expect(await Effect.runPromise(noteChange(ref("made"), "w-1", "second"))).toBe(true);
  expect(await Effect.runPromise(noteChange(ref("made"), "w-2", "other"))).toBe(false);
  expect((await Effect.runPromise(readState(ref("made"))))?.runs[0]?.changes).toEqual(["first", "second"]);
});

test("a standing agent's run ends with its turn: a change it makes later is of no schedule", async () => {
  const startedAt = "2026-12-28T09:00:20.000Z";
  await Effect.runPromise(
    updateState(ref("shared"), (now) =>
      withRun(now, { at: "a", outcome: "started", window: "w-shared", standing: true, startedAt }),
    ),
  );
  await Effect.runPromise(
    updateState(ref("own"), (now) => withRun(now, { at: "a", outcome: "started", window: "w-own" })),
  );
  expect(await Effect.runPromise(noteChange(ref("shared"), "w-shared", "its-work"))).toBe(true);
  expect(await Effect.runPromise(endStandingRuns(ref("shared"), "w-shared"))).toBe(true);
  expect(await Effect.runPromise(endStandingRuns(ref("shared"), "w-shared"))).toBe(false);
  expect(await Effect.runPromise(endStandingRuns(ref("own"), "w-own"))).toBe(false);
  expect(await Effect.runPromise(noteChange(ref("shared"), "w-shared", "other-work"))).toBe(false);
  const [run] = (await Effect.runPromise(readState(ref("shared"))))?.runs ?? [];
  expect(run).toMatchObject({ changes: ["its-work"], endedAt: expect.any(String) as string });
  // An agent of a run's own has no other work.
  expect(await Effect.runPromise(noteChange(ref("own"), "w-own", "later"))).toBe(true);
});

test("the run that last started an agent is remembered however many were skipped since", () => {
  const started = withRun(undefined, { at: "first", outcome: "started", window: "w-1" });
  const state = Array.from({ length: 30 }).reduce<typeof started>(
    (now) => withRun(now, { at: "later", outcome: "skipped" }),
    started,
  );
  expect(state.runs).toHaveLength(20);
  expect(lastStarted(state)?.at).toBe("first");
});

test("the last twenty runs are remembered", () => {
  const state = Array.from({ length: 25 }, (_, index) => index).reduce(
    (now, index) => withRun(now, { at: String(index), outcome: "started" }),
    withRun(undefined, { at: "first", outcome: "started" }),
  );
  expect(state.runs).toHaveLength(20);
  expect(state.runs[0]?.at).toBe("24");
});

const fetchRoute = routeFetchOf(schedulesRoutes);
const send = (method: string, path: string, body?: unknown): Promise<Response> =>
  fetchRoute(`${path}${path.includes("?") ? "&" : "?"}workspace=work`, {
    method,
    ...(body === undefined
      ? {}
      : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  });
const errorOf = async (response: Response): Promise<string> =>
  ((await response.json()) as { error: string }).error;

const withProject = async (id: string, record = ""): Promise<string> => {
  const folder = join(root, "projects", "work", id);
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, "PROJECT.md"), `---\ntitle: ${id}\nrepositories: [/code/app]\n${record}---\n`);
  return folder;
};

test("a schedule is made, listed and edited over its routes, as a file of the project", async () => {
  const folder = await withProject("plans");
  const made = await send("POST", "/api/projects/plans/schedules", {
    title: "Update dependencies",
    cron: "*/15 9 * * 1",
    text: "Update them.",
    timezone: "",
    waitForSlot: false,
    agent: "new",
  });
  expect(made.status).toBe(201);
  const schedule = (await made.json()) as ScheduleDto;
  expect(schedule).toMatchObject({
    id: "update-dependencies",
    file: "update-dependencies.schedule.md",
    title: "Update dependencies",
    enabled: true,
    runs: [],
  });
  expect(Date.parse(schedule.next ?? "")).toBeGreaterThan(Date.now());
  // Its times count from here, not from when the loop first sees it.
  const remembered = await Effect.runPromise(
    readState({ workspace: "work", project: "plans", schedule: "update-dependencies" }),
  );
  expect(remembered?.timing).toBe("*/15 9 * * 1");
  const path = join(folder, "update-dependencies.schedule.md");
  // It reads back, the leading * too, and an empty field is not written.
  expect(Result.isSuccess(parseSchedule(await readFile(path, "utf8")))).toBe(true);
  expect(await readFile(path, "utf8")).not.toMatch(/timezone|waitForSlot|agent/);
  expect((await send("POST", "/api/projects/plans/schedules", { ...schedule, text: "Again" })).status).toBe(
    409,
  );

  await writeFile(
    path,
    `---\ntitle: Update dependencies # weekly\ncron: 0 9 * * 1\nmine: 1\n---\nUpdate them.\n`,
  );
  const [listed] = ((await (await send("GET", "/api/projects/plans/schedules")).json()) as ScheduleListDto)
    .schedules;
  const url = "/api/projects/plans/schedules/update-dependencies";
  expect((await send("PATCH", url, { revision: schedule.revision, enabled: false })).status).toBe(409);
  const edited = await send("PATCH", url, {
    revision: listed?.revision,
    enabled: false,
    waitForSlot: true,
    agent: "standing",
    text: "Update them all.",
  });
  expect(edited.status).toBe(200);
  const off = (await edited.json()) as ScheduleDto;
  expect(off.enabled).toBe(false);
  expect(off.next).toBeUndefined();
  expect(await readFile(path, "utf8")).toBe(
    "---\ntitle: Update dependencies # weekly\ncron: 0 9 * * 1\nmine: 1\nwaitForSlot: true\nagent: standing\nenabled: false\n---\nUpdate them all.\n",
  );
  const on = await send("PATCH", url, {
    revision: off.revision,
    enabled: true,
    waitForSlot: false,
    agent: "new",
  });
  expect(on.status).toBe(200);
  expect(await readFile(path, "utf8")).not.toMatch(/enabled|waitForSlot|agent/);

  const wrong = await send("PATCH", url, {
    revision: ((await on.json()) as ScheduleDto).revision,
    cron: "daily",
  });
  expect(wrong.status).toBe(400);
  expect(await errorOf(wrong)).toContain("five fields");
  expect((await send("PATCH", "/api/projects/plans/schedules/none", { revision: "x" })).status).toBe(404);
});

test("a schedule made under the name of a deleted one starts without what that did", async () => {
  const folder = await withProject("again");
  const draft = { title: "Deps", cron: "0 9 * * 1", text: "Update them." };
  const create = async (): Promise<ScheduleDto> =>
    (await (await send("POST", "/api/projects/again/schedules", draft)).json()) as ScheduleDto;
  await create();
  const of = { workspace: "work", project: "again", schedule: "deps" };
  await Effect.runPromise(
    updateState(of, (now) => withRun(now, { at: "a", outcome: "started", window: "w-1", changes: ["open"] })),
  );
  await rm(join(folder, "deps.schedule.md"));
  expect((await create()).runs).toEqual([]);
});

test("a file that is no schedule is listed with why, and an archived project's schedules do not run", async () => {
  const folder = await withProject("mixed");
  await writeFile(join(folder, "broken.schedule.md"), "nothing");
  await writeFile(
    join(folder, "elsewhere.schedule.md"),
    text("title: Elsewhere\ncron: 0 9 * * 1\nenabled: sometimes"),
  );
  await mkdir(join(folder, "clone"));
  await writeFile(join(folder, "clone", "inner.schedule.md"), text("title: Inner\ncron: 0 9 * * 1"));
  const list = async (): Promise<ScheduleListDto["schedules"]> =>
    ((await (await send("GET", "/api/projects/mixed/schedules")).json()) as ScheduleListDto).schedules;
  const [broken, elsewhere, ...rest] = await list();
  expect(broken?.problem).toContain("no frontmatter");
  expect(elsewhere?.problem).toBe("enabled: must be true or false");
  expect(rest).toEqual([]);
  expect((await send("POST", "/api/projects/mixed/schedules/broken/run")).status).toBe(400);

  await writeFile(join(folder, "elsewhere.schedule.md"), text("title: Elsewhere\ncron: 0 9 * * 1"));
  expect((await list())[1]?.next).toBeDefined();
  await withProject("mixed", "archived: true\n");
  expect((await list())[1]?.next).toBeUndefined();
  expect((await send("POST", "/api/projects/mixed/schedules/elsewhere/run")).status).toBe(400);
});

test("the next times of an expression are answered while it is typed, or why there are none", async () => {
  const times = await send("GET", "/api/schedules/next?cron=0+9+*+*+1&timezone=UTC");
  const { next } = (await times.json()) as { next: string[] };
  expect(next).toHaveLength(3);
  expect(next.every((time) => time.endsWith("T09:00:00.000Z") && new Date(time).getUTCDay() === 1)).toBe(
    true,
  );
  const none = await send("GET", "/api/schedules/next?cron=0+9");
  expect(none.status).toBe(400);
  expect(await errorOf(none)).toContain("five fields");
});
