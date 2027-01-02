/** The orchestrator: a project's queue of marked backlog entries, the changes it starts from it, how many may
 * run at once, and the agents that are started to do so. */
import { beforeAll, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { until } from "@corvi/test-support/wait";
import type { Answer } from "../src/api.ts";
import { git, repositoryWithRemote } from "../src/repositories.ts";
import { suite } from "../src/suite.ts";
import {
  type AgentRun,
  agentIn,
  reporterIn,
  shellEnv,
  standInAgents,
  type Window,
  windowsOf,
} from "../src/terminals.ts";

const corvi = suite("suite-orchestrator", {
  // How long a wait is held open, and how often it looks by itself.
  env: { ...shellEnv, CORVI_ORCHESTRATOR_AWAIT_MS: "5000", CORVI_ORCHESTRATOR_RECHECK_MS: "200" },
  before: standInAgents,
  config: {
    workspaces: [
      { id: "main", name: "Main", settings: { orchestratorMaxActive: 1, orchestratorCooldownSeconds: 0 } },
      { id: "other", name: "Other" },
    ],
  },
});
const { api } = corvi;

let shop = "";
let elsewhere = "";
beforeAll(async () => {
  shop = await repositoryWithRemote(corvi.root(), "shop");
  elsewhere = await repositoryWithRemote(corvi.root(), "elsewhere");
  for (const title of ["Shop", "Empty"])
    expect((await api.post("/api/projects", { title, repositories: [shop] })).status).toBe(201);
});

const project = "?workspace=main&project=shop";
const status = async (): Promise<Answer["body"]> =>
  (await api.get(`/api/orchestrator/status${project}`)).body;
const start = (entry: string): Promise<Answer> => api.post(`/api/orchestrator/start${project}`, { entry });
const settings = (patch: object): Promise<Answer> =>
  api.patch("/api/orchestrator/settings?workspace=main", patch);

/** Write a backlog entry of a project down, marked for pickup unless said otherwise. */
const backlog = async (description: string, of = "shop", marked = true, about = shop): Promise<string> => {
  const { body } = await api.post("/api/backlog", {
    description,
    project: of,
    repositories: [{ path: about, location: "new", branch: { kind: "change" } }],
  });
  if (marked)
    expect((await api.patch(`/api/backlog/${body.id}`, { pickup: { workflow: "feature" } })).status).toBe(
      200,
    );
  return body.id as string;
};
/** The agent that runs in the first window of a change or a project, once it is there. */
const agentOf = async (owner: string, program = "pi"): Promise<AgentRun & { readonly window: Window }> => {
  const { list } = windowsOf(api, owner);
  await until(async () => (await list()).length > 0, true);
  const [window] = (await list()) as [Window];
  return { ...(await agentIn(corvi.root(), program, window.id)), window };
};

let cart = "";
let search = "";

test("the queue holds the marked backlog entries of the project, oldest first", async () => {
  expect(await status()).toMatchObject({ queue: [], changes: [], active: 0, open: 0 });
  cart = await backlog("Fix the cart");
  // A repository that its project does not have keeps no entry out.
  search = await backlog("Fix the search", "shop", true, elsewhere);
  await backlog("Not marked", "shop", false);
  // Of another project with the same repository, and of none: one from before they had a project.
  const other = await backlog("Fix it elsewhere", "empty");
  const lost = await backlog("Fix it for nobody");
  const file = `workspaces-data/main/backlog/${lost}.json`;
  const { project: _, ...old } = await corvi.json(file);
  await corvi.write(file, old);
  const { queue, ...rest } = await status();
  expect(queue.map((entry: { id: string }) => entry.id)).toEqual([cart, search]);
  expect(rest).toMatchObject({
    workspace: "main",
    project: "shop",
    maxActive: 1,
    active: 0,
    open: 0,
    freeSlots: 1,
    cooldownSeconds: 0,
    others: [],
  });
  const overview = (await api.get("/api/orchestrator/overview?workspace=main")).body;
  expect(overview).toMatchObject({ workspace: "main", maxActive: 1, freeSlots: 1, uncovered: [lost] });
  expect(overview.projects).toContainEqual({
    project: "shop",
    title: "Shop",
    // For a client of before, when a project had an agent of its own for this.
    running: false,
    queued: 2,
    waiting: 0,
    open: 0,
  });
  expect(overview.projects).toContainEqual(expect.objectContaining({ project: "empty", queued: 1 }));
  for (const [id, why] of [
    [other, "for the project empty"],
    [lost, "in no project"],
  ] as const) {
    const refused = await start(id);
    expect([refused.status, refused.body.error]).toEqual([409, expect.stringContaining(why)]);
  }
});

test("an entry that is not the project's to start is refused, and stays as it was", async () => {
  const unmarked = await backlog("Not marked either", "shop", false);
  const other = await backlog("Also elsewhere", "empty");
  expect((await start("none")).status).toBe(404);
  expect((await start(unmarked)).status).toBe(409);
  expect((await start(other)).status).toBe(409);
  expect((await api.get(`/api/backlog/${other}`)).body.status).toBe("open");
  expect((await api.post(`/api/orchestrator/start${project}`, {})).status).toBe(400);
  for (const [query, code] of [
    ["?workspace=main", 400],
    ["?workspace=main&project=nothing", 404],
  ] as const) {
    expect((await api.post(`/api/orchestrator/start${query}`, { entry: cart })).status).toBe(code);
    expect((await api.get(`/api/orchestrator/status${query}`)).status).toBe(code);
  }
  expect((await api.get("/api/changes")).body).toEqual([]);
});

test("a start turns the entry into a change with a worktree, a workflow and a working agent", async () => {
  const answer = await start(cart);
  expect(answer.status).toBe(201);
  expect(answer.body).toEqual({ changeId: "fix-the-cart", entryId: cart, started: true });
  expect((await api.get(`/api/backlog/${cart}`)).body).toMatchObject({
    status: "done",
    convertedTo: "fix-the-cart",
  });
  const agent = await agentOf("changes/fix-the-cart");
  const folder = join(corvi.root(), "changes", "fix-the-cart");
  expect(agent.cwd).toBe(folder);
  expect(agent.window).toMatchObject({ agent: true, label: "pi" });
  // The prompt is one argument, after `--`, and sends the agent to the workflow.
  expect(agent.args).toHaveLength(2);
  expect(agent.args[0]).toBe("--");
  expect(agent.args[1]).toContain("workflow");
  expect(await git(join(folder, "shop"), "branch", "--show-current")).toBe("fix-the-cart");
  expect(await Bun.file(join(folder, "workflow.yaml")).exists()).toBe(true);
  // It counts as working from the start, before its agent said anything.
  expect(await status()).toMatchObject({
    active: 1,
    open: 1,
    freeSlots: 0,
    queue: [{ id: search }],
    changes: [{ changeId: "fix-the-cart", entryId: cart, title: "Fix the cart", state: "working" }],
  });
});

test("an entry is started once, and none without a free slot", async () => {
  expect((await start(cart)).status).toBe(409);
  expect((await start(search)).status).toBe(409);
  expect((await api.get("/api/changes")).body).toHaveLength(1);
});

test("a wait is answered when something changes, and ends by itself otherwise", async () => {
  const wait = async (since: string): Promise<Answer["body"]> =>
    (await api.get(`/api/orchestrator/await${project}&since=${since}`)).body;
  const report = reporterIn(corvi.root(), (await agentOf("changes/fix-the-cart")).env);
  await report("working", "--name", "pi");
  const { revision } = await status();
  expect(await wait(revision)).toMatchObject({ outcome: "timeout", status: { revision } });
  const [changed] = await Promise.all([
    wait(revision),
    report("waiting", "--name", "pi", "--reason", "done"),
  ]);
  expect(changed).toMatchObject({
    outcome: "changed",
    status: { active: 0, open: 1, freeSlots: 1, changes: [{ state: "waiting" }] },
  });
  expect(changed.status.revision).not.toBe(revision);
  // One that asks about an older state is answered at once.
  expect((await wait(revision)).outcome).toBe("changed");
});

test("a change whose agent stopped keeps its slot for the cooldown", async () => {
  expect((await settings({ cooldownSeconds: 3600 })).status).toBe(200);
  // The agent was seen working, and stopped just now.
  const report = reporterIn(corvi.root(), (await agentOf("changes/fix-the-cart")).env);
  await report("working", "--name", "pi");
  expect((await status()).changes).toMatchObject([{ state: "working" }]);
  await report("waiting", "--name", "pi", "--reason", "done");
  const cooling = await status();
  expect(cooling).toMatchObject({ freeSlots: 0, changes: [{ state: "working" }] });
  expect(Date.parse(cooling.changes[0].coolingUntil)).toBeGreaterThan(Date.now());
  expect((await start(search)).status).toBe(409);
  await settings({ cooldownSeconds: 0 });
  expect(await status()).toMatchObject({ freeSlots: 1, changes: [{ state: "waiting" }] });
});

test("the number of open changes has a limit of its own", async () => {
  await settings({ maxActive: 4, maxOpen: 1 });
  expect(await status()).toMatchObject({ maxActive: 4, maxOpen: 1, open: 1, freeSlots: 0 });
  expect((await start(search)).status).toBe(409);
  await settings({ maxOpen: null });
  expect((await status()).maxOpen).toBeUndefined();
  expect((await start(search)).status).toBe(201);
  // A change that is finished is not counted, nor listed.
  await agentOf("changes/fix-the-search");
  expect((await status()).open).toBe(2);
  expect((await api.post("/api/changes/fix-the-search/cancel", { force: true })).status).toBe(200);
  expect(await status()).toMatchObject({ open: 1, queue: [], changes: [{ changeId: "fix-the-cart" }] });
});

test("an entry that waits is refused, and released by itself once the other is completed", async () => {
  await settings({ maxActive: 9 });
  const first = await backlog("Lay the floor");
  const second = await backlog("Paint the wall");
  expect((await api.patch(`/api/backlog/${second}`, { waitsFor: [first] })).status).toBe(200);
  const waits = async (): Promise<unknown> =>
    (await status()).queue.find(({ id }: { id: string }) => id === second)?.waits;
  expect(await waits()).toMatchObject([{ id: first, state: "waiting" }]);
  const counted = (await api.get("/api/orchestrator/overview?workspace=main")).body.projects;
  expect(counted).toContainEqual(expect.objectContaining({ project: "shop", waiting: 1 }));
  const refused = await start(second);
  expect(refused.status).toBe(409);
  expect(refused.body.error).toContain(`${first} (Lay the floor), which is open`);

  const { changeId } = (await start(first)).body;
  await agentOf(`changes/${changeId}`);
  expect((await start(second)).status).toBe(409);
  // Held until something happens: a cancel is news too, for then somebody has to look.
  const ended = async (state: string, end: () => Promise<Answer>): Promise<void> => {
    const { revision } = await status();
    const held = api.get(`/api/orchestrator/await${project}&since=${revision}`);
    expect((await end()).status).toBe(200);
    expect((await held).body.outcome).toBe("changed");
    expect(await waits()).toMatchObject([{ state }]);
  };
  await ended("stuck", () => api.post(`/api/changes/${changeId}/cancel`, { force: true }));
  const stuck = await start(second);
  expect(stuck.status).toBe(409);
  expect(stuck.body.error).toContain("was cancelled. That does not come right by itself");
  await ended("waiting", () => api.post(`/api/changes/${changeId}/reopen`));
  // Without a repository there is no pull request to merge first.
  const without = { checkouts: [], force: true };
  expect((await api.post(`/api/changes/${changeId}/repos`, without)).status).toBe(200);
  await ended("finished", () => api.post(`/api/changes/${changeId}/complete`, { force: true }));
  const started = await start(second);
  expect(started.status).toBe(201);
  await agentOf(`changes/${started.body.changeId}`);
  await settings({ maxActive: null });
});

test("an inactive change takes no slot, loses its mark, and can be activated with an agent", async () => {
  await settings({ maxActive: 9 });
  const id = await backlog("Hang the door");
  const { changeId } = (await start(id)).body;
  await agentOf(`changes/${changeId}`);
  expect((await api.post(`/api/changes/${changeId}/deactivate`, { force: true })).status).toBe(200);
  const { queue, changes } = await status();
  expect(queue.map((it: { id: string }) => it.id)).not.toContain(id);
  expect(changes.map((it: { changeId: string }) => it.changeId)).not.toContain(changeId);
  expect((await api.get(`/api/backlog/${id}`)).body).not.toHaveProperty("pickup");
  const again = await api.post(`/api/changes/${changeId}/activate`, { startAgent: true });
  expect([again.status, again.body.agentStarted]).toEqual([200, true]);
  await agentOf(`changes/${changeId}`);
  await settings({ maxActive: null });
});

test("settings are the workspace's own over the defaults, and null takes one back", async () => {
  const read = async (workspace: string): Promise<Answer["body"]> =>
    (await api.get(`/api/orchestrator/settings?workspace=${workspace}`)).body;
  expect(await read("other")).toEqual({
    workspace: "other",
    own: {},
    effective: { maxActive: 3, cooldownSeconds: 60 },
  });
  const set = await settings({ maxActive: 5, cooldownSeconds: 7 });
  expect(set.body).toEqual(await read("main"));
  expect(set.body).toMatchObject({
    own: { maxActive: 5, cooldownSeconds: 7 },
    effective: { maxActive: 5, cooldownSeconds: 7 },
  });
  const written = async (): Promise<Record<string, unknown>> =>
    (await corvi.json("config.json")).workspaces[0].settings;
  expect(await written()).toMatchObject({ orchestratorMaxActive: 5, orchestratorCooldownSeconds: 7 });
  const back = await settings({ maxActive: null, cooldownSeconds: null });
  expect(back.body.effective).toMatchObject({ maxActive: 3, cooldownSeconds: 60 });
  const before = await written();
  expect(before).not.toHaveProperty("orchestratorMaxActive");
  expect(before).not.toHaveProperty("orchestratorCooldownSeconds");
  for (const wrong of [{ maxActive: 0 }, { maxActive: 1.5 }, { cooldownSeconds: -1 }, { maxOpen: "many" }])
    expect({ wrong, status: (await settings(wrong)).status }).toEqual({ wrong, status: 400 });
  expect(await written()).toEqual(before);
});

test("Start opens an ordinary agent of the project, and another one each time", async () => {
  const pickup = (): Promise<Answer> => api.post(`/api/orchestrator/pickup${project}`);
  const first = await pickup();
  expect(first.status).toBe(201);
  const agent = await agentOf("projects/shop");
  expect(first.body).toEqual({ window: agent.window.id });
  // It is called what any agent on its profile is called, and nothing marks it.
  expect(agent.window).toMatchObject({ label: "pi", agent: true });
  expect(agent.window).not.toHaveProperty("standing");
  expect(agent.cwd).toBe(join(corvi.root(), "projects", "main", "shop"));
  expect(agent.args).toHaveLength(2);
  expect(agent.args[1]).toContain("PROJECT.md");
  const second = await pickup();
  expect(second.body.window).not.toBe(first.body.window);
  const { list } = windowsOf(api, "projects/shop");
  const ids = (await list()).map(({ id }) => id);
  expect(ids.sort()).toEqual([first.body.window, second.body.window].sort());
  expect((await api.post("/api/orchestrator/pickup?workspace=main&project=nothing")).status).toBe(404);
});

test("Start sends the prompt that the project has for it, and without one names the file to copy in", async () => {
  const project = "?workspace=main&project=empty";
  const pickup = (): Promise<Answer> => api.post(`/api/orchestrator/pickup${project}`);
  const said = async (window: string): Promise<string | undefined> =>
    (await agentIn(corvi.root(), "pi", window)).args[1];
  const shared = "workspaces/main/orchestrator.prompt.md";
  // The page leads to the file that is sent. Which that is, is no news for an agent that waits.
  const { revision } = (await api.get(`/api/orchestrator/status${project}`)).body;
  const led = async (): Promise<string | undefined> => {
    const { body } = await api.get(`/api/orchestrator/status${project}`);
    expect(body.revision).toBe(revision);
    return body.prompt;
  };
  expect(await led()).toBe("workspace:orchestrator");
  // The one that Corvi ships, filled in.
  const prompts = (await api.get("/api/projects/empty/prompts?workspace=main")).body;
  expect(prompts.map(({ key }: { key: string }) => key)).toContain("workspace:orchestrator");
  const shipped = await said((await pickup()).body.window);
  expect(shipped).toContain('project "Empty" (empty)');
  expect(shipped).toContain(join(corvi.root(), "projects", "main", "empty"));
  expect(shipped).not.toContain("{");
  // Picked in the menu, it opens such an agent too.
  const picked = await api.post("/api/projects/empty/prompts?workspace=main", {
    key: "workspace:orchestrator",
  });
  expect(picked.body).toMatchObject({ submitted: true, started: true, inFront: true });
  expect(await said(picked.body.window.id)).toBe(shipped);

  await corvi.write(shared, "---\nlabel: Mine\n---\nPick up {project_title}.\n");
  expect(await said((await pickup()).body.window)).toContain("Pick up Empty.");
  const own = "projects/main/empty/orchestrator.prompt.md";
  await corvi.write(own, "---\nlabel: Own\n---\nOnly the small ones.\n");
  expect(await said((await pickup()).body.window)).toContain("Only the small ones.");
  expect(await led()).toBe("project:orchestrator");

  // One with a mistake in it is there: it is not passed over, and there is nothing to copy in.
  await corvi.write(
    own,
    "---\nlabel: Own\nusableIn: [project]\ntarget: nowhere\n---\nOnly the small ones.\n",
  );
  const wrong = await pickup();
  expect(wrong.status).toBe(400);
  expect(wrong.body.error).toContain("target: ");
  expect(wrong.body).not.toHaveProperty("lacks");
  expect(await led()).toBe("project:orchestrator");
  await rm(join(corvi.root(), own));
  await rm(join(corvi.root(), shared));
  const { list } = windowsOf(api, "projects/empty");
  const before = (await list()).length;
  expect(await led()).toBeUndefined();
  const refused = await pickup();
  expect(refused.status).toBe(409);
  expect(refused.body).toEqual({ error: expect.any(String), lacks: "orchestrator.prompt.md" });
  expect(await list()).toHaveLength(before);
  const root = { _tag: "workspace", workspace: "main" };
  const copied = await api.post("/api/config/builtins", { root, file: "orchestrator.prompt.md" });
  expect(copied.body).toEqual({ copied: ["orchestrator.prompt.md"] });
  expect((await pickup()).status).toBe(201);
});

test("two agents that start the same entry make one change of it", async () => {
  await settings({ maxActive: 9 });
  const entry = await backlog("Fix it once");
  const answers = await Promise.all([start(entry), start(entry), start(entry)]);
  expect(answers.map(({ status: code }) => code).sort()).toEqual([201, 409, 409]);
  const changes = (await api.get("/api/changes")).body.filter(
    ({ title }: { title: string }) => title === "Fix it once",
  );
  expect(changes).toHaveLength(1);
});
