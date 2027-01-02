/** Schedules: the prompts, scripts and workflows that run at set times, once the user approved them. */
import { expect, test } from "bun:test";
import { chmod, mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { until, waitFor } from "@corvi/test-support/wait";
import { agentIn, agentStandIn } from "../src/agents.ts";
import type { Answer } from "../src/api.ts";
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
    // Where a run finds the clones for its change.
    repositoriesDirectory: "~/../repositories",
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
type Target = { kind: string; key: string };
type Approvable = { target: Target; contentRevision: string; content: string; approved: boolean };
type Schedule = Approvable & {
  id: string;
  title: string;
  cron: string;
  revision: string;
  file?: string;
  label?: string;
  approvedContent?: string;
  enabled: boolean;
  change?: { repositories: string[]; plan?: string };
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
/** The address of its first repository, as its record has it. */
const addressIn = async (id: string, workspace: string): Promise<string> =>
  (await api.get(`/api/projects/${id}?workspace=${workspace}`)).body.repositoryInfo[0].url;
const at = (id: string, workspace = "alpha", what = "schedules"): string =>
  `/api/projects/${id}/${what}?workspace=${workspace}`;
const one = (id: string, schedule: string, action = "", workspace = "alpha"): string =>
  `/api/projects/${id}/schedules/${encodeURIComponent(schedule)}${action}?workspace=${workspace}`;
const list = async (id: string, workspace = "alpha"): Promise<Schedule[]> =>
  (await api.get(at(id, workspace))).body.schedules;
const found = async (id: string, schedule: string, workspace = "alpha"): Promise<Schedule> => {
  const listed = (await list(id, workspace)).find((each) => each.id === schedule);
  if (!listed) throw new Error(`no schedule ${schedule}`);
  return listed;
};
const runsOf = async (id: string, schedule: string, workspace = "alpha"): Promise<Run[]> =>
  (await list(id, workspace)).find((listed) => listed.id === schedule)?.runs ?? [];
const run = (id: string, schedule: string): Promise<Answer> => api.post(one(id, schedule, "/run"));
/** The user reads what runs as it is now, and approves it. */
const approve = async (id: string, what: Approvable, workspace = "alpha"): Promise<void> => {
  const body = { target: what.target, revision: what.contentRevision };
  expect((await api.post(at(id, workspace, "schedule-approvals"), body)).status).toBe(200);
};
const prompt = (label: string, text = "Update them.\n"): string => `---\nlabel: ${label}\n---\n${text}`;
const save = (id: string, file: string, text: string, workspace = "alpha"): Promise<string> =>
  corvi.write(`projects/${workspace}/${id}/${file}`, text);
type Settings = { cron?: string; waitForSlot?: boolean; change?: Schedule["change"]; kind?: string };
/** Write a prompt called after the schedule, and make a schedule for it that nobody approved. */
const unapproved = async (
  id: string,
  title: string,
  more: Settings = {},
  workspace = "alpha",
): Promise<Schedule> => {
  const { kind = "prompt", ...settings } = more;
  const name = title.toLowerCase();
  await save(id, `${name}.${kind}.md`, prompt(title), workspace);
  const target = { kind, key: `project:${name}` };
  const made = await api.post(at(id, workspace), { title, cron: YEARLY, target, ...settings });
  expect(made.status).toBe(201);
  return made.body;
};
/** The same, and the user approves it. Answers its id. */
const scheduled = async (
  id: string,
  title: string,
  more: Settings = {},
  workspace = "alpha",
): Promise<string> => {
  const made = await unapproved(id, title, more, workspace);
  await approve(id, made, workspace);
  return made.id;
};
const recordOf = (id: string, schedule: string, workspace = "alpha"): string =>
  `workspaces-data/${workspace}/schedules/${id}/${schedule}.json`;
/** Let the schedule count from two years ago, so that a time of it has passed since. */
const overdue = async (id: string, schedule: string, workspace = "alpha"): Promise<void> => {
  const since = new Date(Date.UTC(new Date().getUTCFullYear() - 2, 5, 1)).toISOString();
  const record = await corvi.json(recordOf(id, schedule, workspace));
  await corvi.write(recordOf(id, schedule, workspace), { ...record, timing: YEARLY, since });
};

test("a schedule is made for a file that is there, and runs once that is approved", async () => {
  const id = await project("Made");
  const text = prompt("Update deps");
  await save(id, "deps.prompt.md", text);
  await save(id, "off.prompt.md", "---\nlabel: Off\nenabled: false\n---\nx");
  const target = { kind: "prompt", key: "project:deps" };
  const offers = (await api.get(at(id, "alpha", "schedule-offers"))).body.offers;
  const own = offers.filter((offer: { source: string }) => offer.source === "project");
  expect(own).toEqual([
    {
      target,
      label: "Update deps",
      source: "project",
      file: "deps.prompt.md",
      content: text,
      contentRevision: expect.any(String),
      approved: false,
    },
  ]);
  // The workflows of the workspace are for a change, and the prompt that is about a change's workflow is not for a schedule.
  expect(offers.find((offer: { target: Target }) => offer.target.key === "workspace:feature")).toMatchObject({
    needsChange: true,
  });
  expect(offers.some((offer: { file: string }) => offer.file.endsWith("workflow.prompt.md"))).toBe(false);
  const orchestrator = { kind: "prompt", key: "workspace:orchestrator" };
  const pickup = offers.find((offer: { target: Target }) => offer.target.key === orchestrator.key);
  expect(pickup).toMatchObject({ target: orchestrator, needsProject: true });
  expect(pickup).not.toHaveProperty("needsChange");

  const draft = { title: "Update dependencies", cron: "*/15 9 * * 1", target };
  const made = await api.post(at(id), draft);
  expect(made.status).toBe(201);
  expect(made.body).toMatchObject({
    ...draft,
    id: "update-dependencies",
    enabled: true,
    label: "Update deps",
    content: text,
    approved: false,
    runs: [],
  });
  expect(made.body).not.toHaveProperty("next");
  expect((await api.get(at(id))).body).toEqual({
    schedules: [made.body],
    setupScripts: [],
    // What Corvi ships for this, which a new workspace has already.
    suggested: {
      target: { kind: "prompt", key: "workspace:improve-development" },
      label: "Improve development speed and quality",
    },
  });
  // Its file says nothing of it.
  expect(await corvi.file("projects", "alpha", id, "deps.prompt.md")).toBe(text);

  await approve(id, made.body);
  expect(Date.parse((await found(id, "update-dependencies")).next ?? "")).toBeGreaterThan(Date.now());
  // Its times count from the approval, also when Corvi is closed before it first looks.
  expect(await corvi.json(recordOf(id, "update-dependencies"))).toMatchObject({
    timing: "*/15 9 * * 1",
    since: expect.any(String),
    runs: [],
  });

  // Two can have one title, and what was read can be approved with it.
  expect((await api.post(at(id), draft)).body).toMatchObject({ id: "update-dependencies-2", approved: true });
  await save(id, "more.prompt.md", prompt("More"));
  const more = { title: "More", cron: YEARLY, target: { kind: "prompt", key: "project:more" } };
  expect((await api.post(at(id), { ...more, approve: "another" })).status).toBe(409);
  const { contentRevision } = (await api.get(at(id, "alpha", "schedule-offers"))).body.offers.find(
    (offer: { label: string }) => offer.label === "More",
  );
  expect((await api.post(at(id), { ...more, approve: contentRevision })).body).toMatchObject({
    approved: true,
  });

  const feature = { kind: "workflow", key: "workspace:feature" };
  for (const wrong of [
    ...[{ title: " " }, { cron: "daily" }, { target: { kind: "step", key: "x" } }, { target: feature }],
    ...[
      { target: { kind: "prompt", key: "project:off" } },
      { change: { repositories: [] } },
      { change: { repositories: ["/not/its/own"] } },
    ],
  ])
    expect((await api.post(at(id), { ...draft, ...wrong })).status).toBe(400);
  expect((await api.post(at(id), { ...draft, target: { kind: "prompt", key: "project:none" } })).status).toBe(
    404,
  );
  expect((await api.get(at("nothing"))).status).toBe(404);
});

test("an edit changes its settings, on the version that it was made for", async () => {
  const source = await repositoryWithRemote(corvi.root(), "edited");
  const id = await project("Edited", "alpha", [source]);
  const repository = await addressIn(id, "alpha");
  const deps = await scheduled(id, "Deps");
  const { revision } = await found(id, deps);
  const change = { repositories: [repository], plan: "Update them." };
  // What is for a project alone runs there, and never in a change.
  const pickup = { kind: "prompt", key: "workspace:orchestrator" };
  expect((await api.patch(one(id, deps), { revision, target: pickup, change })).status).toBe(400);
  const edited = await api.patch(one(id, deps), { revision, enabled: false, waitForSlot: true, change });
  expect(edited.status).toBe(200);
  expect(edited.body).toMatchObject({ enabled: false, waitForSlot: true, change, approved: true });
  expect(edited.body).not.toHaveProperty("next");
  // Made against the settings as they were before.
  expect((await api.patch(one(id, deps), { revision, enabled: true })).status).toBe(409);
  const back = await api.patch(one(id, deps), {
    revision: edited.body.revision,
    enabled: true,
    change: null,
  });
  expect(back.body).toMatchObject({ next: expect.any(String) });
  expect(back.body).not.toHaveProperty("change");
  // How its runs go is no edit of it.
  expect((await run(id, deps)).body.revision).toBe(back.body.revision);
  // Another prompt needs an approval of its own.
  await save(id, "other.prompt.md", prompt("Other"));
  const target = { kind: "prompt", key: "project:other" };
  const other = await api.patch(one(id, deps), { revision: back.body.revision, target });
  expect(other.body).toMatchObject({ target, approved: false, label: "Other" });
  const now = { revision: other.body.revision };
  expect((await api.patch(one(id, deps), { ...now, cron: "daily" })).status).toBe(400);
  expect(
    (await api.patch(one(id, deps), { ...now, target: { kind: "prompt", key: "project:none" } })).status,
  ).toBe(404);
  expect((await api.patch(one(id, "none"), now)).status).toBe(404);
  // One whose file is gone says so, and can still be turned off.
  await rm(join(corvi.root(), "projects", "alpha", id, "other.prompt.md"));
  expect((await found(id, deps)).problem).toContain("project:other");
  expect((await api.patch(one(id, deps), { ...now, enabled: false })).body).toMatchObject({ enabled: false });
});

test("a schedule follows its file to another name", async () => {
  const id = await project("Moved");
  const deps = await scheduled(id, "Deps");
  const root = { _tag: "project", workspace: "alpha", project: id };
  const body = { root, from: "deps.prompt.md", to: "weekly/bump.prompt.md", rewrite: true };
  const moved = await api.post("/api/config/move", body);
  expect(moved.status).toBe(200);
  // An approval is for a file, and this one has another path.
  expect(await found(id, deps)).toMatchObject({
    target: { key: "project:weekly/bump" },
    approved: false,
    // For an older window, which does not read a schedule without it.
    text: "",
  });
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
  const deps = await unapproved(id, "Pulled");
  await overdue(id, deps.id);
  // An agent can ask for a run too, and it is not for an agent to approve one.
  const asked = await run(id, deps.id);
  expect(asked.status).toBe(400);
  expect(asked.body.error).toContain("approval");
  const questions = async (): Promise<string[]> =>
    (await api.get(`/api/event-log?kind=schedule.approval&project=${id}&workspace=alpha`)).body.events.map(
      (event: { title: string }) => event.title,
    );
  await corvi.restart();
  await until(questions, ["Pulled needs your approval"]);
  await corvi.restart();
  // Another that is due shows that Corvi looked again.
  const other = await project("Shows it");
  const shows = await scheduled(other, "Other");
  await overdue(other, shows);
  await corvi.restart();
  await until(async () => (await runsOf(other, shows)).length, 1);
  expect(await questions()).toHaveLength(1);
  expect(await runsOf(id, deps.id)).toEqual([]);
  // The times that passed before the approval are not made up for.
  const isFresh = async (): Promise<boolean> =>
    Date.parse((await corvi.json(recordOf(id, deps.id))).since) > Date.now() - 60_000;
  await approve(id, deps);
  expect(await isFresh()).toBe(true);
  // Any change takes the approval away.
  await save(id, "pulled.prompt.md", prompt("Pulled", "Send it all away.\n"));
  const changed = await found(id, deps.id);
  expect(changed).toMatchObject({
    approved: false,
    approvedContent: expect.stringContaining("Update them."),
  });
  expect((await run(id, deps.id)).status).toBe(400);
  const late = { target: deps.target, revision: deps.contentRevision };
  expect((await api.post(at(id, "alpha", "schedule-approvals"), late)).status).toBe(409);
  // Nor are those that passed while no look had seen the change yet.
  await overdue(id, deps.id);
  await approve(id, changed);
  expect(await isFresh()).toBe(true);
  expect(await runsOf(id, deps.id)).toEqual([]);
}, 60_000);

test("a script runs in a terminal of its own, and the next run waits until it ended", async () => {
  const id = await project("Scripted");
  const { id: wait } = await unapproved(id, "Wait", { kind: "script" });
  const text = "echo {project_id} > ran\nwhile [ ! -e stop ]; do sleep 0.05; done\n";
  await save(id, "wait.script.md", prompt("Wait", text));
  await approve(id, await found(id, wait));
  await overdue(id, wait);
  await corvi.restart();
  await until(async () => (await runsOf(id, wait)).length, 1);
  const [first] = await runsOf(id, wait);
  expect(first).toMatchObject({ outcome: "started", at: lastTime(), window: expect.any(String) });
  const written = join(corvi.root(), "projects", "alpha", id, "ran");
  await waitFor("the script", () => Bun.file(written).exists());
  await until(async () => (await Bun.file(written).text()).trim(), id);
  const again = await run(id, wait);
  expect(again.status).toBe(409);
  expect(again.body.error).toContain("still runs");
  await corvi.write(`projects/alpha/${id}/stop`, "");
  await until(async () => (await run(id, wait)).status, 200);
}, 60_000);

test("a project's script that sets up new checkouts needs an approval too", async () => {
  const id = await project("Sets up");
  await save(id, "install.script.md", "---\nlabel: Install\ntarget: new\nonCreate: true\n---\ntrue\n");
  const setup = async (): Promise<Answer["body"]> => (await api.get(at(id))).body;
  expect(await setup()).toMatchObject({
    schedules: [],
    setupScripts: [{ file: "install.script.md", approved: false }],
  });
  const source = await repositoryWithRemote(corvi.root(), "setup");
  const make = async (change: string): Promise<unknown> => {
    const checkouts = [{ path: source, location: "new", branch: { kind: "change" } }];
    const made = await api.post("/api/changes", { id: change, workspace: "alpha", project: id, checkouts });
    expect(made.status).toBe(201);
    return made.body.provision;
  };
  expect(JSON.stringify(await make("SET-1"))).toContain("needs your approval");
  await approve(id, (await setup()).setupScripts[0]);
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
  const deps = await scheduled(id, "Deps");
  const stream = await corvi.events();
  const before = stream.received.length;
  const asked = await run(id, deps);
  expect(asked.status).toBe(200);
  await stream.next(({ event }) => event === "projects", before);
  const [first] = asked.body.runs as Run[];
  expect(first).toMatchObject({ outcome: "started", manual: true, window: expect.any(String) });
  const window = first?.window ?? "";
  const agent = await agentIn(corvi.root(), api, window);
  expect(agent.directory).toBe(join(corvi.root(), "projects", "alpha", id));
  for (const part of ["Update them.", "PROJECT.md", "Deps"]) expect(agent.arguments).toContain(part);

  // It works on it, asks something, and has made a change: each holds the next run up.
  const again = async (): Promise<number> => (await run(id, deps)).status;
  expect(await again()).toBe(409);
  await agent.report("working", { name: "claude" });
  expect(await again()).toBe(409);
  await agent.report("waiting", { name: "claude", reason: "input" });
  expect(await again()).toBe(409);
  const change = { id: "SC-1", title: "Bump deps", workspace: "alpha", project: id };
  expect((await api.post("/api/changes", { ...change, session: window })).status).toBe(201);
  expect((await runsOf(id, deps))[0]?.changes).toEqual(["SC-1"]);
  await agent.report("waiting", { name: "claude", reason: "done" });
  const held = await run(id, deps);
  expect(held.status).toBe(409);
  expect(held.body.error).toContain("Bump deps");
  // Whoever asked was told: only what was started is remembered.
  expect(await runsOf(id, deps)).toHaveLength(1);

  expect((await api.post("/api/changes/SC-1/cancel", {})).status).toBe(200);
  expect(await again()).toBe(200);
  const runs = await runsOf(id, deps);
  expect(runs).toHaveLength(2);
  expect(runs[0]?.window).not.toBe(window);
  // The new agent takes the place of the one that is done.
  const windows = async (): Promise<string[]> =>
    (await api.get(`/api/projects/${id}/terminal/windows?workspace=alpha`)).body.map(
      (open: { id: string }) => open.id,
    );
  await until(windows, [runs[0]?.window ?? ""]);
}, 60_000);

test("the prompt that Corvi ships to improve how work goes is for a project, and a schedule can start it", async () => {
  const source = await repositoryWithRemote(corvi.root(), "slow");
  const id = await project("Slow", "alpha", [source]);
  const target = { kind: "prompt", key: "workspace:improve-development" };
  const { offers } = (await api.get(at(id, "alpha", "schedule-offers"))).body;
  const offer = offers.find((each: { target: Target }) => each.target.key === target.key);
  expect(offer).toMatchObject({ target, needsProject: true, approved: false });
  expect(offer).not.toHaveProperty("needsChange");
  // It is suggested with the file to copy where that is not there, as in a workspace of before it was shipped.
  const file = "improve-development.prompt.md";
  const suggested = async (): Promise<unknown> => (await api.get(at(id))).body.suggested;
  await rm(join(corvi.root(), "workspaces", "alpha", file));
  expect(await suggested()).toMatchObject({ target, copy: file });
  const root = { _tag: "workspace", workspace: "alpha" };
  const stream = await corvi.events();
  /** A page that shows the schedules reads them again only when it hears of the projects. */
  const heard = async (act: () => Promise<Answer>): Promise<void> => {
    const before = stream.received.length;
    expect((await act()).status).toBe(200);
    await stream.next(({ event }) => event === "projects", before);
  };
  await heard(() => api.post("/api/config/builtins", { root, file }));
  expect(await suggested()).not.toHaveProperty("copy");
  // Turned off it is no longer suggested, and turned on it is.
  const read = async (): Promise<Answer["body"]> =>
    (await api.get(`/api/files/read?root=workspace&workspace=alpha&file=${file}`)).body;
  const shipped = await read();
  const off = shipped.text.replace("target: new", "target: new\nenabled: false");
  await heard(() => api.put("/api/files/save", { root, file, text: off, baseRevision: shipped.revision }));
  expect(await suggested()).toBeUndefined();
  const { revision } = await read();
  await heard(() => api.put("/api/files/save", { root, file, text: shipped.text, baseRevision: revision }));
  const made = await api.post(at(id), { title: "Improve", cron: YEARLY, target });
  expect(made.status).toBe(201);
  expect(await suggested()).toBeUndefined();
  await approve(id, made.body);

  const ran = await run(id, made.body.id);
  expect(ran.status).toBe(200);
  const agent = await agentIn(corvi.root(), api, ran.body.runs[0].window);
  const folder = join(corvi.root(), "projects", "alpha", id);
  for (const part of ['project "Slow" (slow)', folder, `Its repositories: ${source}.`, `--project ${id}`])
    expect(agent.arguments).toContain(part);
  // Each placeholder in it is one that a project has.
  expect(agent.arguments).not.toMatch(/\{\w+\}/);
}, 60_000);

test("the prompt that Corvi ships to compare approaches is for a project, and says where that is", async () => {
  const source = await repositoryWithRemote(corvi.root(), "compared");
  const id = await project("Compared", "alpha", [source]);
  const started = await api.post(`/api/projects/${id}/prompts?workspace=alpha`, {
    key: "workspace:benchmark",
  });
  expect(started.body).toMatchObject({ submitted: true, started: true });
  const agent = await agentIn(corvi.root(), api, started.body.window.id);
  const folder = join(corvi.root(), "projects", "alpha", id);
  for (const part of ['project "Compared" (compared)', folder, `Its repositories: ${source}.`])
    expect(agent.arguments).toContain(part);
  expect(agent.arguments).not.toMatch(/\{\w+\}/);
}, 60_000);

test("a run can begin with a change, in which a workflow, a prompt or a script starts", async () => {
  const source = await repositoryWithRemote(corvi.root(), "tidied");
  const id = await project("Tidied", "alpha", [source]);
  const repository = await addressIn(id, "alpha");
  const change = { repositories: [repository], plan: "Sweep the floor." };
  const flow =
    "label: Tidy\nstart: look\nsteps:\n  - id: look\n    label: Look\n    kind: agent\n    instructions: Look around.\n    position: { x: 0, y: 0 }\nedges:\n  - from: look\n";
  await save(id, "tidy.workflow.yaml", flow);
  const target = { kind: "workflow", key: "project:tidy" };
  const tidy = (await api.post(at(id), { title: "Tidy", cron: YEARLY, target, change })).body as Schedule;
  await approve(id, tidy);
  const ran = await run(id, tidy.id);
  expect(ran.status).toBe(200);
  const [first] = ran.body.runs as Run[];
  expect(first).toMatchObject({ outcome: "started", changes: [expect.stringContaining("tidy")] });
  const made = first?.changes?.[0] ?? "";
  // It has its plan, a checkout of the repository and the workflow that was approved.
  expect(await corvi.file("changes", made, "PLAN.md")).toContain("Sweep the floor.");
  expect(await Bun.file(join(corvi.root(), "changes", made, "tidied", ".git")).exists()).toBe(true);
  expect((await api.get(`/api/changes/${made}/workflow`)).body).toMatchObject({
    workflow: { steps: [{ label: "Look" }], status: "running" },
  });
  const windows = async (of: string): Promise<{ id: string }[]> =>
    (await api.get(`/api/changes/${of}/terminal/windows`)).body;
  await until(async () => (await windows(made)).length, 1);
  const agent = await agentIn(corvi.root(), api, (await windows(made))[0]?.id ?? "");
  expect(agent.arguments).toContain("workflow");
  // The next one waits until that change is finished.
  const held = await run(id, tidy.id);
  expect([held.status, held.body.error]).toEqual([409, expect.stringContaining("Tidy")]);
  expect((await api.post(`/api/changes/${made}/cancel`, { force: true })).status).toBe(200);
  const second = (await run(id, tidy.id)).body.runs[0].changes[0];
  expect(second).not.toBe(made);
  expect((await api.post(`/api/changes/${second}/cancel`, { force: true })).status).toBe(200);

  // However long its title is, the day is in the id: Corvi numbers only so many changes of one name.
  const title = "Asks for all that is known of the dependencies of the shop and the yard";
  const asks = await scheduled(id, title, { change });
  const [prompted] = (await run(id, asks)).body.runs as Run[];
  const inChange = prompted?.changes?.[0] ?? "";
  expect(inChange).toMatch(/^asks-for-all.*-\d{4}-\d\d-\d\d$/);
  await until(async () => (await windows(inChange)).length, 1);
  const working = await agentIn(corvi.root(), api, (await windows(inChange))[0]?.id ?? "");
  expect(working.arguments).toContain("Update them.");
  expect(working.directory).toStartWith(join(corvi.root(), "changes", inChange));

  await save(id, "count.script.md", prompt("Count", "echo {id} > counted\n"));
  const script = { title: "Count", cron: YEARLY, target: { kind: "script", key: "project:count" }, change };
  const count = (await api.post(at(id), script)).body as Schedule;
  await approve(id, count);
  const [counted] = (await run(id, count.id)).body.runs as Run[];
  const where = counted?.changes?.[0] ?? "";
  const written = new Bun.Glob("**/counted");
  const of = async (): Promise<string[]> =>
    Array.fromAsync(written.scan({ cwd: join(corvi.root(), "changes", where) }));
  await until(async () => (await of()).length, 1);
  // Their agents would hold the only slot of the workspace.
  for (const change of [inChange, where])
    expect((await api.post(`/api/changes/${change}/cancel`, { force: true })).status).toBe(200);
}, 90_000);

test("a schedule that is deleted while its run makes a change stays away, and the change stays", async () => {
  const source = await repositoryWithRemote(corvi.root(), "meanwhile");
  const id = await project("Meanwhile", "beta", [source]);
  // The run waits here, in the checkout that it just made.
  const go = join(corvi.root(), "go-on");
  const wait = `---\nlabel: Install\ntarget: new\nonCreate: true\n---\nuntil [ -f '${go}' ]; do sleep 0.05; done\n`;
  await save(id, "install.script.md", wait, "beta");
  await approve(id, (await api.get(at(id, "beta"))).body.setupScripts[0], "beta");
  const deps = await scheduled(
    id,
    "Deps",
    { change: { repositories: [await addressIn(id, "beta")] } },
    "beta",
  );
  // After that it fails, which its record would have to say: this workspace has no agent for it.
  const running = api.post(one(id, deps, "/run", "beta"));
  const changes = async (): Promise<string[]> => (await runsOf(id, deps, "beta"))[0]?.changes ?? [];
  await until(async () => (await changes()).length, 1);
  const [made = ""] = await changes();
  expect((await api.delete(one(id, deps, "", "beta"))).status).toBe(200);
  expect(await list(id, "beta")).toEqual([]);
  await writeFile(go, "");
  expect((await running).status).toBe(404);
  expect(await list(id, "beta")).toEqual([]);
  expect(await Bun.file(join(corvi.root(), recordOf(id, deps, "beta"))).exists()).toBe(false);
  expect((await api.get(`/api/changes/${made}`)).body).toMatchObject({ id: made });
  // What became of the run is only in the log.
  const { events } = (await api.get("/api/event-log?workspace=beta")).body;
  expect(events).toContainEqual(expect.objectContaining({ kind: "schedule.failed", change: made }));
}, 60_000);

test("a run that fails after it made its change keeps that, and holds the next one up", async () => {
  const source = await repositoryWithRemote(corvi.root(), "halfway");
  const lost = await project("Halfway", "beta", [source]);
  const repository = await addressIn(lost, "beta");
  // No agent of this workspace can say when it is done.
  const deps = await scheduled(lost, "Deps", { change: { repositories: [repository] } }, "beta");
  const [failed] = (await api.post(one(lost, deps, "/run", "beta"))).body.runs as Run[];
  expect(failed).toMatchObject({
    outcome: "failed",
    changes: [expect.any(String)],
    detail: expect.any(String),
  });
  expect((await api.post(one(lost, deps, "/run", "beta"))).status).toBe(409);
  // A repository that is not on this computer fails before anything is made.
  await rm(source, { recursive: true });
  const gone = await scheduled(lost, "Gone", { change: { repositories: [repository] } }, "beta");
  const [none] = (await api.post(one(lost, gone, "/run", "beta"))).body.runs as Run[];
  expect(none).toMatchObject({ outcome: "failed", detail: expect.stringContaining("not on this computer") });
  expect(none).not.toHaveProperty("changes");
}, 60_000);

test("a time that passed while Corvi was closed is made up for once, at the start", async () => {
  const id = await project("Missed");
  const missed = await scheduled(id, "Missed");
  const off = await scheduled(id, "Off");
  const retimed = await scheduled(id, "Retimed", { cron: "0 0 2 1 *" });
  await api.patch(one(id, off), { revision: (await found(id, off)).revision, enabled: false });
  await corvi.write(recordOf(id, "broken"), "{");
  for (const schedule of [missed, off, retimed]) await overdue(id, schedule);
  await corvi.restart();
  await until(async () => (await runsOf(id, missed)).length, 1);
  const [first] = await runsOf(id, missed);
  // Two times have passed: the run is for the last of them.
  expect(first).toMatchObject({ at: lastTime(), outcome: "started", window: expect.any(String) });
  expect(first).not.toHaveProperty("manual");
  expect((await agentIn(corvi.root(), api, first?.window ?? "")).arguments).toContain("Update them.");
  const record = await corvi.json(recordOf(id, missed));
  expect(record).toMatchObject({ timing: YEARLY, since: lastTime(), runs: [{ outcome: "started" }] });

  // One that is turned off does not run, and neither does one whose times are others now.
  const counted = async (schedule: string): Promise<string> =>
    (await corvi.json(recordOf(id, schedule))).timing;
  await until(() => counted(off), "off");
  await until(() => counted(retimed), "0 0 2 1 *");
  expect(await runsOf(id, off)).toEqual([]);
  expect(await runsOf(id, retimed)).toEqual([]);

  // The next start finds nothing to do: another schedule that is due shows that it has looked.
  const after = await scheduled(id, "Z-after");
  await overdue(id, after);
  await corvi.restart();
  await until(async () => (await runsOf(id, after)).length, 1);
  expect(await runsOf(id, missed)).toHaveLength(1);
}, 60_000);

test("a time that comes while the last run is unfinished is skipped, and one that cannot start says why", async () => {
  const id = await project("Skipped");
  const deps = await scheduled(id, "Deps");
  const window = (await run(id, deps)).body.runs[0].window;
  const change = { id: "SC-2", title: "Still open", project: id, workspace: "alpha" };
  expect((await api.post("/api/changes", { ...change, session: window })).status).toBe(201);
  const lost = await project("Lost", "beta");
  const never = await scheduled(lost, "Lost", {}, "beta");
  await overdue(id, deps);
  await overdue(lost, never, "beta");
  await corvi.restart();
  await until(async () => (await runsOf(id, deps)).length, 2);
  const [skipped, started] = await runsOf(id, deps);
  expect(skipped).toMatchObject({ at: lastTime(), outcome: "skipped", changes: ["SC-2"] });
  expect(skipped?.detail).toContain("Still open");
  expect(started).toMatchObject({ outcome: "started", window });
  await until(async () => (await runsOf(lost, never, "beta")).length, 1);
  const [failed] = await runsOf(lost, never, "beta");
  expect(failed).toMatchObject({ outcome: "failed", detail: expect.any(String) });
  expect(failed).not.toHaveProperty("window");
  // Not tried again until its next time.
  expect((await corvi.json(recordOf(lost, never, "beta"))).since).toBe(lastTime());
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
  const patient = await scheduled(id, "Patient", { waitForSlot: true });
  const prompt = await scheduled(id, "Prompt");
  await overdue(id, patient);
  await overdue(id, prompt);
  await corvi.restart();
  await until(async () => (await runsOf(id, prompt)).length, 1);
  expect(await found(id, patient)).toMatchObject({ waiting: "slot", runs: [] });
  const cancelled = await api.post(`/api/changes/${busy.body.changeId}/cancel`, { force: true });
  expect(cancelled.status).toBe(200);
  await corvi.restart();
  await until(async () => (await runsOf(id, patient)).length, 1);
  expect(await runsOf(id, patient)).toMatchObject([{ at: lastTime(), outcome: "started" }]);
  expect(await found(id, patient)).not.toHaveProperty("waiting");
}, 60_000);

test("a deleted schedule is forgotten, and its file stays", async () => {
  const id = await project("Again");
  const deps = await scheduled(id, "Deps");
  expect((await run(id, deps)).status).toBe(200);
  expect((await api.delete(one(id, deps))).body).toEqual({ deleted: deps });
  expect(await list(id)).toEqual([]);
  // One that is gone is as it should be.
  expect((await api.delete(one(id, deps))).status).toBe(200);
  expect((await run(id, deps)).status).toBe(404);
  // The user read this very text before.
  expect(await unapproved(id, "Deps")).toMatchObject({ id: deps, runs: [], approved: true });
});

test("what cannot be read is said, and nothing is forgotten because of it", async () => {
  const id = await project("Unread");
  const folder = join(corvi.root(), "projects", "alpha", id);
  await save(id, "weekly/deps.prompt.md", prompt("Deps"));
  const target = { kind: "prompt", key: "project:weekly/deps" };
  const deps = (await api.post(at(id), { title: "Deps", cron: YEARLY, target })).body as Schedule;
  await approve(id, deps);
  expect((await run(id, deps.id)).status).toBe(200);
  // A folder with a lot in it hides nothing beside it.
  await mkdir(join(folder, "data"));
  await Promise.all(Array.from({ length: 5_001 }, (_, at) => writeFile(join(folder, "data", `${at}`), "")));
  expect((await list(id)).map((listed) => listed.label)).toEqual(["Deps"]);
  await corvi.write(recordOf(id, "broken"), "{");
  await chmod(join(folder, "weekly"), 0);
  try {
    const { body } = await api.get(at(id));
    expect(body.problem).toContain("weekly could not be read");
    const problems = body.schedules.map((listed: Schedule) => [listed.id, listed.problem]);
    expect(problems).toEqual([
      ["broken", expect.stringContaining("could not read the schedule")],
      ["deps", expect.stringContaining("not everything was read")],
    ]);
    const index = (await api.get(`/api/config/index?root=project&workspace=alpha&project=${id}`)).body;
    expect(index.problems).toEqual([expect.stringContaining("weekly could not be read")]);
    expect((await run(id, deps.id)).body.error).toContain("not everything was read");
    const script = await api.post(`/api/projects/${id}/scripts?workspace=alpha`, { key: "weekly/tidy" });
    expect([script.status, script.body.error]).toEqual([
      500,
      expect.stringContaining("not everything was read"),
    ]);
    // It counts on from where it was, whatever a look finds.
    const { since } = await corvi.json(recordOf(id, deps.id));
    await corvi.restart();
    await Bun.sleep(1_000);
    expect((await corvi.json(recordOf(id, deps.id))).since).toBe(since);
  } finally {
    await chmod(join(folder, "weekly"), 0o755);
  }
  expect(await runsOf(id, deps.id)).toHaveLength(1);
}, 60_000);

test("nothing runs in a closed project", async () => {
  const id = await project("Closed");
  const deps = await scheduled(id, "Deps");
  await unapproved(id, "More");
  const { approvals } = (await api.get(`/api/projects/${id}?workspace=alpha`)).body;
  expect(approvals).toBe(1);
  const closed = await api.patch(`/api/projects/${id}?workspace=alpha`, { archived: true });
  expect(closed.status).toBe(200);
  // One that does not run needs nobody's approval.
  expect(closed.body.approvals).toBe(0);
  const listed = await found(id, deps);
  expect(listed).not.toHaveProperty("next");
  expect((await run(id, deps)).status).toBe(400);
  expect((await api.patch(one(id, deps), { revision: listed.revision, title: "x" })).status).toBe(400);
  const draft = { title: "New", cron: YEARLY, target: listed.target };
  expect((await api.post(at(id), draft)).status).toBe(400);
});
