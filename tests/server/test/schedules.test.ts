/** Schedules: Markdown files of a project that say when to start an agent, and on what. */
import { expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { until, waitFor } from "@corvi/test-support/wait";
import { agentIn, agentStandIn } from "../src/agents.ts";
import { repository } from "../src/repositories.ts";
import { suite } from "../src/suite.ts";

const corvi = suite("suite-schedules", {
  config: {
    workspaces: [
      { id: "alpha", name: "Alpha" },
      // Its agent cannot say when it is done here, so no schedule may start it.
      { id: "beta", name: "Beta", settings: { harnessProfileDefaults: { user: "harness:opencode" } } },
    ],
    harnessProfileDefaults: { user: "harness:claude" },
    orchestratorHarnessProfile: "harness:claude",
    orchestratorMaxActive: 1,
  },
  before: (root) => agentStandIn(root, "claude"),
});
const { api } = corvi;

/** Once a year, so that no test meets one of its times: a test says that one has passed. */
const YEARLY = "0 0 1 1 *";
const lastTime = (): string => new Date(Date.UTC(new Date().getUTCFullYear(), 0, 1)).toISOString();

type Run = {
  at: string;
  outcome: string;
  window?: string;
  startedAt?: string;
  endedAt?: string;
  detail?: string;
  changes?: string[];
  manual?: boolean;
  standing?: boolean;
};
type Schedule = {
  id: string;
  title: string;
  cron: string;
  revision: string;
  enabled: boolean;
  text: string;
  next?: string;
  problem?: string;
  waiting?: string;
  runs: Run[];
};

const project = async (title: string, workspace = "alpha", repositories: string[] = []): Promise<string> => {
  const made = await api.post(`/api/projects?workspace=${workspace}`, { title, repositories });
  expect(made.status).toBe(201);
  return made.body.id;
};
const at = (id: string, workspace = "alpha"): string =>
  `/api/projects/${id}/schedules?workspace=${workspace}`;
const one = (id: string, schedule: string, action = ""): string =>
  `/api/projects/${id}/schedules/${schedule}${action}?workspace=alpha`;
const list = async (id: string, workspace = "alpha"): Promise<Schedule[]> =>
  (await api.get(at(id, workspace))).body.schedules;
const runsOf = async (id: string, schedule: string, workspace = "alpha"): Promise<Run[]> =>
  (await list(id, workspace)).find((listed) => listed.id === schedule)?.runs ?? [];
/** Write a schedule's file by hand. */
const byHand = (id: string, schedule: string, fields: string, workspace = "alpha"): Promise<string> =>
  corvi.write(`projects/${workspace}/${id}/${schedule}.schedule.md`, `---\n${fields}\n---\nUpdate them.\n`);
const yearly = (title: string, more = ""): string => `title: ${title}\ncron: ${YEARLY}\ntimezone: UTC${more}`;
const stateFile = (id: string, schedule: string, workspace = "alpha"): string =>
  `workspaces-data/${workspace}/schedules/${id}/${schedule}.json`;
/** Let the schedule count from two years ago, so that a time of it has passed since. */
const overdue = async (id: string, schedule: string, workspace = "alpha"): Promise<void> => {
  const since = new Date(Date.UTC(new Date().getUTCFullYear() - 2, 5, 1)).toISOString();
  const runs = await runsOf(id, schedule, workspace);
  await corvi.write(stateFile(id, schedule, workspace), { timing: `${YEARLY} UTC`, since, runs });
};

test("a schedule is made as a file of its project, and says when it runs next", async () => {
  const id = await project("Made");
  const draft = { title: "Update dependencies", cron: "*/15 9 * * 1", text: "Update them." };
  const made = await api.post(at(id), { ...draft, timezone: "", waitForSlot: false, agent: "new" });
  expect(made.status).toBe(201);
  expect(made.body).toMatchObject({
    ...draft,
    id: "update-dependencies",
    file: "update-dependencies.schedule.md",
    enabled: true,
    runs: [],
  });
  expect(Date.parse(made.body.next)).toBeGreaterThan(Date.now());
  // Only what was chosen is written.
  const text = await corvi.file("projects", "alpha", id, "update-dependencies.schedule.md");
  expect(text).not.toMatch(/timezone|waitForSlot|agent|enabled/);
  expect(text).toEndWith("\n---\nUpdate them.\n");
  expect(await list(id)).toEqual([made.body]);
  // Its times count from now, also when Corvi is closed before it first looks.
  expect(await corvi.json(stateFile(id, "update-dependencies"))).toMatchObject({
    timing: "*/15 9 * * 1",
    since: expect.any(String),
    runs: [],
  });

  expect((await api.post(at(id), draft)).status).toBe(409);
  for (const wrong of [{ title: " " }, { cron: "daily" }, { text: "" }, { timezone: "Mars/Base" }])
    expect((await api.post(at(id), { ...draft, title: "Other", ...wrong })).status).toBe(400);
  expect((await api.get(at("nothing"))).status).toBe(404);
});

test("an edit changes its fields and leaves the rest of the file as written", async () => {
  const id = await project("Edited");
  await byHand(id, "deps", "title: Update dependencies # weekly\ncron: 0 9 * * 1\nmine: 1");
  const [listed] = await list(id);
  const edited = await api.patch(one(id, "deps"), {
    revision: listed?.revision,
    enabled: false,
    waitForSlot: true,
    agent: "standing",
    text: "Update them all.",
  });
  expect(edited.status).toBe(200);
  expect(edited.body.enabled).toBe(false);
  expect(edited.body).not.toHaveProperty("next");
  const text = (): Promise<string> => corvi.file("projects", "alpha", id, "deps.schedule.md");
  expect(await text()).toBe(
    "---\ntitle: Update dependencies # weekly\ncron: 0 9 * * 1\nmine: 1\nwaitForSlot: true\nagent: standing\nenabled: false\n---\nUpdate them all.\n",
  );
  // Made against the file as it was before.
  expect((await api.patch(one(id, "deps"), { revision: listed?.revision, enabled: true })).status).toBe(409);
  const back = await api.patch(one(id, "deps"), {
    revision: edited.body.revision,
    enabled: true,
    waitForSlot: false,
    agent: "new",
  });
  expect(back.body.next).toBeDefined();
  expect(await text()).toBe(
    "---\ntitle: Update dependencies # weekly\ncron: 0 9 * * 1\nmine: 1\n---\nUpdate them all.\n",
  );
  const zoned = await api.patch(one(id, "deps"), { revision: back.body.revision, timezone: "Asia/Tokyo" });
  expect(await text()).toContain("timezone: Asia/Tokyo\n");
  const { revision } = (await api.patch(one(id, "deps"), { revision: zoned.body.revision, timezone: null }))
    .body;
  expect(await text()).not.toContain("timezone");
  expect((await api.patch(one(id, "deps"), { revision, cron: "daily" })).status).toBe(400);
  expect((await api.patch(one(id, "none"), { revision })).status).toBe(404);
});

test("files written by hand are listed as they are, also one that is no schedule", async () => {
  const id = await project("By hand");
  await corvi.write(`projects/alpha/${id}/a-broken.schedule.md`, "nothing");
  await byHand(id, "b-fine", "title: Fine\ncron: 0 9 * * 1\ntimezone: UTC");
  // A clone in the folder has files of its own.
  await corvi.write(`projects/alpha/${id}/clone/inner.schedule.md`, "---\ntitle: Inner\n---\n");
  const [broken, fine, ...rest] = await list(id);
  expect(rest).toEqual([]);
  expect(broken).toMatchObject({ id: "a-broken", title: "a-broken", problem: expect.any(String) });
  expect(broken).not.toHaveProperty("next");
  expect((await api.post(one(id, "a-broken", "/run"))).status).toBe(400);
  const next = new Date(fine?.next ?? "");
  expect([next.getUTCDay(), next.getUTCHours(), next.getUTCMinutes()]).toEqual([1, 9, 0]);
  await byHand(id, "b-fine", "title: Fine now\ncron: 30 9 * * 1\ntimezone: UTC");
  const [, changed] = await list(id);
  expect(changed?.title).toBe("Fine now");
  expect(new Date(changed?.next ?? "").getUTCMinutes()).toBe(30);
});

test("the next times of an expression are answered while it is typed, or that there are none", async () => {
  const { next } = (await api.get("/api/schedules/next?cron=0+9+*+*+1&timezone=UTC")).body;
  expect(next).toHaveLength(3);
  for (const time of next) {
    expect(time).toEndWith("T09:00:00.000Z");
    expect(new Date(time).getUTCDay()).toBe(1);
  }
  const [zoned] = (await api.get("/api/schedules/next?cron=0+9+*+*+*&timezone=Asia/Tokyo")).body.next;
  expect(zoned).toEndWith("T00:00:00.000Z");
  for (const wrong of ["", "cron=0+9", "cron=0+0+30+2+*", "cron=0+9+*+*+*&timezone=Mars/Base"])
    expect((await api.get(`/api/schedules/next?${wrong}`)).status).toBe(400);
});

test("a run asked for starts an agent on the text, and the next waits until all of that is finished", async () => {
  const source = await repository(corvi.root(), "deps");
  const id = await project("Upkeep", "alpha", [source]);
  await byHand(id, "deps", yearly("Update deps"));
  const stream = await corvi.events();
  const before = stream.received.length;
  const asked = await api.post(one(id, "deps", "/run"));
  expect(asked.status).toBe(200);
  await stream.next(({ event }) => event === "projects", before);
  const [run] = asked.body.runs as Run[];
  expect(run).toMatchObject({ outcome: "started", manual: true, window: expect.any(String) });
  const window = run?.window ?? "";
  const agent = await agentIn(corvi.root(), api, window);
  expect(agent.directory).toBe(join(corvi.root(), "projects", "alpha", id));
  for (const part of ["Update them.", "PROJECT.md", "Update deps"]) expect(agent.arguments).toContain(part);

  // It works on it, asks something, and has made a change: each holds the next run up.
  const again = async (): Promise<number> => (await api.post(one(id, "deps", "/run"))).status;
  expect(await again()).toBe(409);
  await agent.report("working", { name: "claude" });
  expect(await again()).toBe(409);
  await agent.report("waiting", { name: "claude", reason: "input" });
  expect(await again()).toBe(409);
  const made = await api.post("/api/changes", {
    id: "SC-1",
    title: "Bump deps",
    state: "Ideation",
    workspace: "alpha",
    project: id,
    session: window,
  });
  expect(made.status).toBe(201);
  expect((await runsOf(id, "deps"))[0]?.changes).toEqual(["SC-1"]);
  await agent.report("waiting", { name: "claude", reason: "done" });
  const held = await api.post(one(id, "deps", "/run"));
  expect(held.status).toBe(409);
  expect(held.body.error).toContain("Bump deps");
  // Whoever asked was told: only what was started is remembered.
  expect(await runsOf(id, "deps")).toHaveLength(1);

  expect((await api.post("/api/changes/SC-1/cancel", {})).status).toBe(200);
  expect(await again()).toBe(200);
  const runs = await runsOf(id, "deps");
  expect(runs).toHaveLength(2);
  expect(runs[0]?.window).not.toBe(window);
  // The new agent takes the place of the one that is done.
  const windows = async (): Promise<string[]> =>
    (await api.get(`/api/projects/${id}/terminal/windows?workspace=alpha`)).body.map(
      (open: { id: string }) => open.id,
    );
  await until(windows, [runs[0]?.window ?? ""]);
}, 60_000);

test("a time that passed while Corvi was closed is made up for once, at the start", async () => {
  const id = await project("Missed");
  await byHand(id, "missed", yearly("Missed"));
  await byHand(id, "off", yearly("Off", "\nenabled: false"));
  await byHand(id, "retimed", "title: Retimed\ncron: 0 0 2 1 *\ntimezone: UTC");
  await corvi.write(`projects/alpha/${id}/broken.schedule.md`, "nothing");
  for (const schedule of ["missed", "off", "retimed"]) await overdue(id, schedule);
  await corvi.restart();
  await until(async () => (await runsOf(id, "missed")).length, 1);
  const [run] = await runsOf(id, "missed");
  // Two times have passed: the run is for the last of them.
  expect(run).toMatchObject({ at: lastTime(), outcome: "started", window: expect.any(String) });
  expect(run).not.toHaveProperty("manual");
  expect((await agentIn(corvi.root(), api, run?.window ?? "")).arguments).toContain("Update them.");
  const state = await corvi.json(stateFile(id, "missed"));
  expect(state).toMatchObject({ timing: `${YEARLY} UTC`, since: lastTime(), runs: [{ outcome: "started" }] });

  // One that is turned off does not run, and neither does one whose times are others now.
  const counted = async (schedule: string): Promise<string> =>
    (await corvi.json(stateFile(id, schedule))).timing;
  await until(() => counted("off"), "off");
  await until(() => counted("retimed"), "0 0 2 1 * UTC");
  expect(await runsOf(id, "off")).toEqual([]);
  expect(await runsOf(id, "retimed")).toEqual([]);

  // The next start finds nothing to do: another schedule that is due shows that it has looked.
  await byHand(id, "z-after", yearly("After"));
  await overdue(id, "z-after");
  await corvi.restart();
  await until(async () => (await runsOf(id, "z-after")).length, 1);
  expect(await runsOf(id, "missed")).toHaveLength(1);
}, 60_000);

test("a time that comes while the last run is unfinished is skipped, and one that cannot start says why", async () => {
  const id = await project("Skipped");
  await byHand(id, "deps", yearly("Update deps"));
  const window = (await api.post(one(id, "deps", "/run"))).body.runs[0].window;
  const change = { id: "SC-2", title: "Still open", state: "Ideation", project: id, workspace: "alpha" };
  expect((await api.post("/api/changes", { ...change, session: window })).status).toBe(201);
  const lost = await project("Lost", "beta");
  await byHand(lost, "lost", yearly("Lost"), "beta");
  await overdue(id, "deps");
  await overdue(lost, "lost", "beta");
  await corvi.restart();
  await until(async () => (await runsOf(id, "deps")).length, 2);
  const [skipped, started] = await runsOf(id, "deps");
  expect(skipped).toMatchObject({ at: lastTime(), outcome: "skipped", changes: ["SC-2"] });
  expect(skipped?.detail).toContain("Still open");
  expect(started).toMatchObject({ outcome: "started", window });
  await until(async () => (await runsOf(lost, "lost", "beta")).length, 1);
  const [failed] = await runsOf(lost, "lost", "beta");
  expect(failed).toMatchObject({ outcome: "failed", detail: expect.any(String) });
  expect(failed).not.toHaveProperty("window");
  // Not tried again until its next time.
  expect((await corvi.json(stateFile(lost, "lost", "beta"))).since).toBe(lastTime());
  const logged = async (kind: string): Promise<string[]> =>
    (await api.get(`/api/event-log?kind=${kind}`)).body.events.map(
      (event: { project: string }) => event.project,
    );
  await waitFor("the log", async () => (await logged("schedule.failed")).includes(lost));
  await waitFor("the log", async () => (await logged("schedule.skipped")).includes(id));
}, 60_000);

test("a schedule for the project's standing agent shares it, and waits while it is busy", async () => {
  const id = await project("Shared");
  await byHand(id, "first", yearly("First", "\nagent: standing"));
  await byHand(id, "second", yearly("Second", "\nagent: standing"));
  await overdue(id, "first");
  await corvi.restart();
  await until(async () => (await runsOf(id, "first")).length, 1);
  const [run] = await runsOf(id, "first");
  expect(run).toMatchObject({ outcome: "started", standing: true });
  const agent = await agentIn(corvi.root(), api, run?.window ?? "");
  await agent.report("working", { name: "claude" });
  expect((await api.post(one(id, "second", "/run"))).status).toBe(409);
  await overdue(id, "second");
  const second = async (): Promise<Schedule | undefined> =>
    (await list(id)).find((listed) => listed.id === "second");
  expect((await second())?.waiting).toBe("agent");
  expect((await second())?.runs).toEqual([]);

  // Nothing of it has passed any more, so that only what is asked for here is run.
  const since = new Date().toISOString();
  await corvi.write(stateFile(id, "second"), { timing: `${YEARLY} UTC`, since, runs: [] });

  // Its turn ends, and with it the run; the next text is typed into the same window.
  await agent.report("waiting", { name: "claude", reason: "done" });
  await waitFor("the run to end", async () => (await runsOf(id, "first"))[0]?.endedAt !== undefined);
  expect((await api.post(one(id, "second", "/run"))).body.runs[0]).toMatchObject({
    window: agent.window,
    standing: true,
  });
  await waitFor("the text", async () => (await agent.typed()).includes('the schedule "Second"'));
}, 60_000);

test("a schedule that waits for a slot stays due until a change that is worked on makes room", async () => {
  const source = await repository(corvi.root(), "busy");
  const id = await project("Busy", "alpha", [source]);
  const entry = await api.post("/api/feedback?workspace=alpha", {
    description: "Keep busy",
    repositories: [{ path: source, location: "new", branch: { kind: "change" } }],
  });
  await api.patch(`/api/feedback/${entry.body.id}?workspace=alpha`, { pickup: { workflow: "feature" } });
  const busy = await api.post(`/api/orchestrator/start?workspace=alpha&project=${id}`, {
    entry: entry.body.id,
  });
  expect(busy.body).toMatchObject({ started: true });
  await byHand(id, "patient", yearly("Patient", "\nwaitForSlot: true"));
  await byHand(id, "prompt", yearly("Prompt"));
  await overdue(id, "patient");
  await overdue(id, "prompt");
  await corvi.restart();
  await until(async () => (await runsOf(id, "prompt")).length, 1);
  const patient = async (): Promise<Schedule | undefined> =>
    (await list(id)).find((listed) => listed.id === "patient");
  expect(await patient()).toMatchObject({ waiting: "slot", runs: [] });
  const cancelled = await api.post(`/api/changes/${busy.body.changeId}/cancel`, { force: true });
  expect(cancelled.status).toBe(200);
  await corvi.restart();
  await until(async () => (await runsOf(id, "patient")).length, 1);
  expect(await runsOf(id, "patient")).toMatchObject([{ at: lastTime(), outcome: "started" }]);
  expect(await patient()).not.toHaveProperty("waiting");
}, 60_000);

test("a deleted schedule is forgotten, and one made under its name starts afresh", async () => {
  const id = await project("Again");
  const draft = { title: "Deps", cron: YEARLY, timezone: "UTC", text: "Update them." };
  await api.post(at(id), draft);
  expect((await api.post(one(id, "deps", "/run"))).status).toBe(200);
  await rm(join(corvi.root(), "projects", "alpha", id, "deps.schedule.md"));
  expect(await list(id)).toEqual([]);
  const made = await api.post(at(id), draft);
  expect([made.status, made.body.runs]).toEqual([201, []]);
});

test("nothing runs in an archived project", async () => {
  const id = await project("Archived");
  await byHand(id, "deps", yearly("Update deps"));
  const { revision } = (await api.get(`/api/projects/${id}?workspace=alpha`)).body;
  const archived = await api.patch(`/api/projects/${id}?workspace=alpha`, { revision, archived: true });
  expect(archived.status).toBe(200);
  const [listed] = await list(id);
  expect(listed).not.toHaveProperty("next");
  expect((await api.post(one(id, "deps", "/run"))).status).toBe(400);
  expect((await api.patch(one(id, "deps"), { revision: listed?.revision, title: "x" })).status).toBe(400);
  expect((await api.post(at(id), { title: "New", cron: YEARLY, text: "x" })).status).toBe(400);
});
