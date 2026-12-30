/** Schedules: the prompts and scripts of a project that run by themselves, once the user approved them. */
import { expect, test } from "bun:test";
import { chmod, mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { until, waitFor } from "@corvi/test-support/wait";
import { agentIn, agentStandIn } from "../src/agents.ts";
import { repositoryWithRemote } from "../src/repositories.ts";
import { suite } from "../src/suite.ts";

const corvi = suite("suite-schedules", {
  config: {
    workspaces: [
      { id: "alpha", name: "Alpha" },
      // Its agent cannot say when it is done here, so no schedule may start it.
      { id: "beta", name: "Beta", settings: { harnessProfileDefaults: { user: "harness:opencode" } } },
    ],
    harnessProfileDefaults: { user: "harness:claude" },
    orchestratorMaxActive: 1,
    machineName: "desk",
  },
  // The times of a schedule are those of the computer.
  env: { TZ: "UTC" },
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
  detail?: string;
  changes?: string[];
  manual?: boolean;
};
type Schedule = {
  id: string;
  kind: string;
  title: string;
  cron: string;
  revision: string;
  content: string;
  approved: boolean;
  approvedContent?: string;
  enabled: boolean;
  text: string;
  next?: string;
  problem?: string;
  waiting?: string;
  runs: Run[];
};

/** A test names a prompt without what its name ends with. */
const fileOf = (schedule: string): string => (schedule.endsWith(".md") ? schedule : `${schedule}.prompt.md`);
const project = async (title: string, workspace = "alpha", repositories: string[] = []): Promise<string> => {
  const made = await api.post(`/api/projects?workspace=${workspace}`, { title, repositories });
  expect(made.status).toBe(201);
  return made.body.id;
};
const at = (id: string, workspace = "alpha"): string =>
  `/api/projects/${id}/schedules?workspace=${workspace}`;
const one = (id: string, schedule: string, action = ""): string =>
  `/api/projects/${id}/schedules/${encodeURIComponent(fileOf(schedule))}${action}?workspace=alpha`;
const list = async (id: string, workspace = "alpha"): Promise<Schedule[]> =>
  (await api.get(at(id, workspace))).body.schedules;
const runsOf = async (id: string, schedule: string, workspace = "alpha"): Promise<Run[]> =>
  (await list(id, workspace)).find((listed) => listed.id === fileOf(schedule))?.runs ?? [];
/** The user reads the file as it is now, and approves it. */
const approve = async (id: string, schedule: string, workspace = "alpha"): Promise<Schedule> => {
  const listed = (await list(id, workspace)).find((found) => found.id === fileOf(schedule));
  const path = one(id, schedule, "/approve").replace("workspace=alpha", `workspace=${workspace}`);
  const answer = await api.post(path, { revision: listed?.revision });
  expect(answer.status).toBe(200);
  expect(answer.body.approved).toBe(true);
  return answer.body;
};
/** Write a file by hand, without an approval. */
const unapproved = (id: string, schedule: string, fields: string, text = "Update them.\n"): Promise<string> =>
  corvi.write(`projects/alpha/${id}/${fileOf(schedule)}`, `---\n${fields}\n---\n${text}`);
/** The same, and the user approves it. */
const byHand = async (id: string, schedule: string, fields: string, workspace = "alpha"): Promise<void> => {
  await corvi.write(`projects/${workspace}/${id}/${fileOf(schedule)}`, `---\n${fields}\n---\nUpdate them.\n`);
  await approve(id, schedule, workspace);
};
const yearly = (title: string, more = ""): string =>
  `label: ${title}\ncron: ${YEARLY}\ncronRunner: desk${more}`;
const stateFile = (id: string, schedule: string, workspace = "alpha"): string =>
  `workspaces-data/${workspace}/schedules/${id}/${encodeURIComponent(fileOf(schedule))}.json`;
/** Let the schedule count from two years ago, so that a time of it has passed since. */
const overdue = async (id: string, schedule: string, workspace = "alpha"): Promise<void> => {
  const since = new Date(Date.UTC(new Date().getUTCFullYear() - 2, 5, 1)).toISOString();
  const runs = await runsOf(id, schedule, workspace);
  await corvi.write(stateFile(id, schedule, workspace), { timing: YEARLY, since, runs });
};

test("a schedule is made as a prompt of its project for this computer, and runs once it is approved", async () => {
  const id = await project("Made");
  const draft = { title: "Update dependencies", cron: "*/15 9 * * 1", text: "Update them." };
  const made = await api.post(at(id), { ...draft, waitForSlot: false });
  expect(made.status).toBe(201);
  expect(made.body).toMatchObject({
    ...draft,
    id: "update-dependencies.prompt.md",
    kind: "prompt",
    cronRunner: "desk",
    enabled: true,
    approved: false,
    runs: [],
  });
  expect(made.body).not.toHaveProperty("next");
  // Only what was chosen is written.
  const text = await corvi.file("projects", "alpha", id, "update-dependencies.prompt.md");
  expect(text).not.toMatch(/waitForSlot|enabled/);
  expect(text).toEndWith("\n---\nUpdate them.\n");
  expect(made.body.content).toBe(text);
  expect((await api.get(at(id))).body).toEqual({ machine: "desk", schedules: [made.body] });

  const approved = await approve(id, "update-dependencies");
  expect(Date.parse(approved.next ?? "")).toBeGreaterThan(Date.now());
  // Its times count from the approval, also when Corvi is closed before it first looks.
  expect(await corvi.json(stateFile(id, "update-dependencies"))).toMatchObject({
    timing: "*/15 9 * * 1",
    since: expect.any(String),
    runs: [],
  });

  expect((await api.post(at(id), draft)).status).toBe(409);
  for (const wrong of [{ title: " " }, { cron: "daily" }, { text: "" }, { kind: "step" }])
    expect((await api.post(at(id), { ...draft, title: "Other", ...wrong })).status).toBe(400);
  expect((await api.get(at("nothing"))).status).toBe(404);
});

test("an edit changes its fields, leaves the rest of the file as written, and needs an approval again", async () => {
  const id = await project("Edited");
  const first = "label: Update dependencies # weekly\ncron: 0 9 * * 1\ncronRunner: desk\nmine: 1";
  await byHand(id, "deps", first);
  const [listed] = await list(id);
  const edited = await api.patch(one(id, "deps"), {
    revision: listed?.revision,
    enabled: false,
    waitForSlot: true,
    text: "Update them all.",
  });
  expect(edited.status).toBe(200);
  expect(edited.body).toMatchObject({ enabled: false, approved: false, approvedContent: listed?.content });
  expect(edited.body).not.toHaveProperty("next");
  const text = (): Promise<string> => corvi.file("projects", "alpha", id, "deps.prompt.md");
  expect(await text()).toBe(`---\n${first}\nwaitForSlot: true\nenabled: false\n---\nUpdate them all.\n`);
  // Made against the file as it was before, and so is this approval.
  const late = { revision: listed?.revision };
  expect((await api.patch(one(id, "deps"), { ...late, enabled: true })).status).toBe(409);
  expect((await api.post(one(id, "deps", "/approve"), late)).status).toBe(409);
  expect((await api.post(one(id, "deps", "/approve"), {})).status).toBe(400);
  const back = await api.patch(one(id, "deps"), {
    revision: edited.body.revision,
    enabled: true,
    waitForSlot: false,
    text: "Update them.",
  });
  // The same text as the one that was approved.
  expect(back.body).toMatchObject({ approved: true, content: listed?.content, next: expect.any(String) });
  // What the user writes in Corvi they have read.
  const written = { revision: back.body.revision, text: "Update some.", approve: true };
  const kept = await api.patch(one(id, "deps"), written);
  expect(kept.body).toMatchObject({ approved: true, text: "Update some." });
  const { revision } = kept.body;
  expect((await api.patch(one(id, "deps"), { revision, cron: "daily" })).status).toBe(400);
  expect((await api.patch(one(id, "none"), { revision })).status).toBe(404);
});

test("files written by hand are listed as they are, also in folders and when they do not read", async () => {
  const id = await project("By hand");
  await unapproved(id, "a-broken", "label: Broken\ncron: * * * * *");
  await byHand(id, "weekly/b-fine", "label: Fine\ncron: 0 9 * * 1\ncronRunner: desk");
  await unapproved(id, "c-elsewhere", "label: Elsewhere\ncron: 0 9 * * 1\ncronRunner: laptop");
  // A clone in the folder has files of its own, and a prompt that nobody timed is no schedule.
  await corvi.write(`projects/alpha/${id}/clone/.git`, "gitdir: elsewhere");
  await corvi.write(
    `projects/alpha/${id}/clone/inner.prompt.md`,
    "---\nlabel: Inner\ncron: 0 9 * * 1\n---\nx",
  );
  await corvi.write(`projects/alpha/${id}/plain.prompt.md`, "---\nlabel: Plain\n---\nx");
  const [broken, elsewhere, fine, ...rest] = await list(id);
  expect(rest).toEqual([]);
  expect(broken).toMatchObject({ id: "a-broken.prompt.md", problem: expect.stringContaining("quotes") });
  expect((await api.post(one(id, "a-broken", "/run"))).status).toBe(400);
  expect((await api.post(one(id, "a-broken", "/approve"), { revision: broken?.revision })).status).toBe(400);
  expect((await approve(id, "c-elsewhere")).next).toBeUndefined();
  expect(elsewhere).toMatchObject({
    title: "Elsewhere",
    cronRunner: "laptop",
    file: "c-elsewhere.prompt.md",
  });
  const next = new Date(fine?.next ?? "");
  expect([next.getUTCDay(), next.getUTCHours(), next.getUTCMinutes()]).toEqual([1, 9, 0]);
  await byHand(id, "weekly/b-fine", "label: Fine now\ncron: 30 9 * * 1\ncronRunner: desk");
  const changed = (await list(id)).find((listed) => listed.id === "weekly/b-fine.prompt.md");
  expect(changed?.title).toBe("Fine now");
  expect(new Date(changed?.next ?? "").getUTCMinutes()).toBe(30);
});

test("the next times of an expression are answered while it is typed, or that there are none", async () => {
  const { next } = (await api.get("/api/schedules/next?cron=0+9+*+*+1")).body;
  expect(next).toHaveLength(3);
  for (const time of next) {
    expect(time).toEndWith("T09:00:00.000Z");
    expect(new Date(time).getUTCDay()).toBe(1);
  }
  for (const wrong of ["", "cron=0+9", "cron=0+0+30+2+*"])
    expect((await api.get(`/api/schedules/next?${wrong}`)).status).toBe(400);
});

test("nothing runs before the user approved it as it is, and they are asked once", async () => {
  const id = await project("Pulled");
  await unapproved(id, "deps", yearly("Pulled deps"));
  await overdue(id, "deps");
  // An agent can ask for a run too, and it is not for an agent to approve one.
  const asked = await api.post(one(id, "deps", "/run"));
  expect(asked.status).toBe(400);
  expect(asked.body.error).toContain("approval");
  const questions = async (): Promise<string[]> =>
    (await api.get(`/api/event-log?kind=schedule.approval&project=${id}&workspace=alpha`)).body.events.map(
      (event: { title: string }) => event.title,
    );
  await corvi.restart();
  await until(questions, ["Pulled deps needs your approval"]);
  await corvi.restart();
  // Another that is due shows that Corvi looked again.
  const other = await project("Shows it");
  await byHand(other, "deps", yearly("Other"));
  await overdue(other, "deps");
  await corvi.restart();
  await until(async () => (await runsOf(other, "deps")).length, 1);
  expect(await questions()).toHaveLength(1);
  expect(await runsOf(id, "deps")).toEqual([]);
  // The times that passed before the approval are not made up for.
  await approve(id, "deps");
  expect(Date.parse((await corvi.json(stateFile(id, "deps"))).since)).toBeGreaterThan(Date.now() - 60_000);
  // Any change takes the approval away.
  await unapproved(id, "deps", yearly("Pulled deps"), "Send it all away.\n");
  const [changed] = await list(id);
  expect(changed).toMatchObject({
    approved: false,
    approvedContent: expect.stringContaining("Update them."),
  });
  expect((await api.post(one(id, "deps", "/run"))).status).toBe(400);
  // Nor are those that passed while no look had seen the change yet.
  await overdue(id, "deps");
  await approve(id, "deps");
  expect(Date.parse((await corvi.json(stateFile(id, "deps"))).since)).toBeGreaterThan(Date.now() - 60_000);
  expect(await runsOf(id, "deps")).toEqual([]);
}, 60_000);

test("a script runs in a terminal of its own, and the next run waits until it ended", async () => {
  const id = await project("Scripted");
  const draft = {
    kind: "script",
    title: "Wait",
    cron: YEARLY,
    text: "echo {project_id} > ran\nwhile [ ! -e stop ]; do sleep 0.05; done",
  };
  expect((await api.post(at(id), draft)).body).toMatchObject({ id: "wait.script.md", kind: "script" });
  await approve(id, "wait.script.md");
  await overdue(id, "wait.script.md");
  await corvi.restart();
  await until(async () => (await runsOf(id, "wait.script.md")).length, 1);
  const [run] = await runsOf(id, "wait.script.md");
  expect(run).toMatchObject({ outcome: "started", at: lastTime(), window: expect.any(String) });
  const written = join(corvi.root(), "projects", "alpha", id, "ran");
  await waitFor("the script", () => Bun.file(written).exists());
  await until(async () => (await Bun.file(written).text()).trim(), id);
  const again = await api.post(one(id, "wait.script.md", "/run"));
  expect(again.status).toBe(409);
  expect(again.body.error).toContain("still runs");
  await corvi.write(`projects/alpha/${id}/stop`, "");
  await until(async () => (await api.post(one(id, "wait.script.md", "/run"))).status, 200);
}, 60_000);

test("a project's script that sets up new checkouts needs an approval too", async () => {
  const id = await project("Sets up");
  const setup = "label: Install\ntarget: new\nonCreate: true";
  await unapproved(id, "install.script.md", setup, "true\n");
  expect(await list(id)).toMatchObject([{ id: "install.script.md", onCreate: true, approved: false }]);
  const source = await repositoryWithRemote(corvi.root(), "setup");
  const make = async (change: string): Promise<unknown> => {
    const checkouts = [{ path: source, location: "new", branch: { kind: "change" } }];
    const made = await api.post("/api/changes", { id: change, workspace: "alpha", project: id, checkouts });
    expect(made.status).toBe(201);
    return made.body.provision;
  };
  expect(JSON.stringify(await make("SET-1"))).toContain("needs your approval");
  await approve(id, "install.script.md");
  expect(JSON.stringify(await make("SET-2"))).not.toContain("needs your approval");

  // One in a folder that cannot be read may have to run, and may be the one that is copied or saved.
  const secret = join(corvi.root(), "projects", "alpha", id, "secret");
  await mkdir(secret);
  await chmod(secret, 0);
  try {
    expect(JSON.stringify(await make("SET-3"))).toContain("secret could not be read");
    const root = { _tag: "project", workspace: "alpha", project: id };
    const copied = await api.post("/api/config/builtins", { root, file: "plan.step.md" });
    expect([copied.status, copied.body.error]).toEqual([
      500,
      expect.stringContaining("secret could not be read"),
    ]);
  } finally {
    await chmod(secret, 0o755);
  }
}, 60_000);

test("a run asked for starts an agent on the text, and the next waits until all of that is finished", async () => {
  const source = await repositoryWithRemote(corvi.root(), "deps");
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
  await byHand(id, "retimed", "label: Retimed\ncron: 0 0 2 1 *\ncronRunner: desk");
  await unapproved(id, "broken", "cron: nothing");
  for (const schedule of ["missed", "off", "retimed"]) await overdue(id, schedule);
  await corvi.restart();
  await until(async () => (await runsOf(id, "missed")).length, 1);
  const [run] = await runsOf(id, "missed");
  // Two times have passed: the run is for the last of them.
  expect(run).toMatchObject({ at: lastTime(), outcome: "started", window: expect.any(String) });
  expect(run).not.toHaveProperty("manual");
  expect((await agentIn(corvi.root(), api, run?.window ?? "")).arguments).toContain("Update them.");
  const state = await corvi.json(stateFile(id, "missed"));
  expect(state).toMatchObject({ timing: YEARLY, since: lastTime(), runs: [{ outcome: "started" }] });

  // One that is turned off does not run, and neither does one whose times are others now.
  const counted = async (schedule: string): Promise<string> =>
    (await corvi.json(stateFile(id, schedule))).timing;
  await until(() => counted("off"), "off");
  await until(() => counted("retimed"), "0 0 2 1 *");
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

test("a schedule that waits for a slot stays due until a change that is worked on makes room", async () => {
  const source = await repositoryWithRemote(corvi.root(), "busy");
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
    (await list(id)).find((listed) => listed.id === "patient.prompt.md");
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
  const draft = { title: "Deps", cron: YEARLY, text: "Update them." };
  await api.post(at(id), draft);
  await approve(id, "deps");
  expect((await api.post(one(id, "deps", "/run"))).status).toBe(200);
  await rm(join(corvi.root(), "projects", "alpha", id, "deps.prompt.md"));
  expect(await list(id)).toEqual([]);
  const made = await api.post(at(id), draft);
  // The user read this very text before.
  expect([made.status, made.body.runs, made.body.approved]).toEqual([201, [], true]);
});

test("what cannot be read is said, and nothing is forgotten because of it", async () => {
  const id = await project("Unread");
  const folder = join(corvi.root(), "projects", "alpha", id);
  await byHand(id, "weekly/deps", yearly("Deps"));
  expect((await api.post(one(id, "weekly/deps", "/run"))).status).toBe(200);
  const memory = join(corvi.root(), stateFile(id, "weekly/deps"));
  await until(async () => (await runsOf(id, "weekly/deps")).length, 1);
  // A folder with a lot in it hides nothing beside it.
  await mkdir(join(folder, "data"));
  await Promise.all(Array.from({ length: 5_001 }, (_, at) => writeFile(join(folder, "data", `${at}`), "")));
  expect((await list(id)).map((listed) => listed.id)).toEqual(["weekly/deps.prompt.md"]);
  await chmod(join(folder, "weekly"), 0);
  try {
    const { body } = await api.get(at(id));
    expect([body.schedules, body.problem]).toEqual([[], expect.stringContaining("weekly could not be read")]);
    const index = (await api.get(`/api/config/index?root=project&workspace=alpha&project=${id}`)).body;
    expect(index.problems).toEqual([expect.stringContaining("weekly could not be read")]);
    expect((await api.post(one(id, "weekly/deps", "/run"))).body.error).toContain("not everything was read");
    const script = await api.post(`/api/projects/${id}/scripts?workspace=alpha`, { key: "weekly/tidy" });
    expect([script.status, script.body.error]).toEqual([
      500,
      expect.stringContaining("not everything was read"),
    ]);
    // The look at the start is one that would forget it.
    await corvi.restart();
    await Bun.sleep(1_000);
    expect(await Bun.file(memory).exists()).toBe(true);
  } finally {
    await chmod(join(folder, "weekly"), 0o755);
  }
  expect(await runsOf(id, "weekly/deps")).toHaveLength(1);
}, 60_000);

test("nothing runs in a closed project", async () => {
  const id = await project("Closed");
  await byHand(id, "deps", yearly("Update deps"));
  await unapproved(id, "more", yearly("Update more"));
  const { approvals } = (await api.get(`/api/projects/${id}?workspace=alpha`)).body;
  expect(approvals).toBe(1);
  const closed = await api.patch(`/api/projects/${id}?workspace=alpha`, { archived: true });
  expect(closed.status).toBe(200);
  // One that does not run needs nobody's approval.
  expect(closed.body.approvals).toBe(0);
  const [listed] = await list(id);
  expect(listed).not.toHaveProperty("next");
  expect((await api.post(one(id, "deps", "/run"))).status).toBe(400);
  expect((await api.patch(one(id, "deps"), { revision: listed?.revision, title: "x" })).status).toBe(400);
  expect((await api.post(at(id), { title: "New", cron: YEARLY, text: "x" })).status).toBe(400);
});
