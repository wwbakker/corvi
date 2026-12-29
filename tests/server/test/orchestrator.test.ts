/** The orchestrator: a project's queue of marked feedback, the changes it starts from it, how many may
 * run at once, and the project's own agent. */
import { beforeAll, expect, test } from "bun:test";
import { join } from "node:path";
import { until } from "@corvi/test-support/wait";
import type { Answer } from "../src/api.ts";
import { git, repository } from "../src/repositories.ts";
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
  shop = await repository(corvi.root(), "shop");
  elsewhere = await repository(corvi.root(), "elsewhere");
  for (const title of ["Shop", "Empty"])
    expect((await api.post("/api/projects", { title, repositories: [shop] })).status).toBe(201);
});

const project = "?workspace=main&project=shop";
const status = async (): Promise<Answer["body"]> =>
  (await api.get(`/api/orchestrator/status${project}`)).body;
const start = (entry: string): Promise<Answer> => api.post(`/api/orchestrator/start${project}`, { entry });
const settings = (patch: object): Promise<Answer> =>
  api.patch("/api/orchestrator/settings?workspace=main", patch);

/** Write feedback about a repository down, marked for pickup unless said otherwise. */
const feedback = async (description: string, about = shop, marked = true): Promise<string> => {
  const { body } = await api.post("/api/feedback", {
    description,
    repositories: [{ path: about, location: "new", branch: { kind: "change" } }],
  });
  if (marked)
    expect((await api.patch(`/api/feedback/${body.id}`, { pickup: { workflow: "feature" } })).status).toBe(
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

test("the queue holds the marked feedback about the project's repositories, oldest first", async () => {
  expect(await status()).toMatchObject({ queue: [], changes: [], active: 0, open: 0 });
  cart = await feedback("Fix the cart");
  search = await feedback("Fix the search");
  await feedback("Not marked", shop, false);
  const other = await feedback("Fix it elsewhere", elsewhere);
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
  expect(overview).toMatchObject({ workspace: "main", maxActive: 1, freeSlots: 1, uncovered: [other] });
  expect(overview.projects).toContainEqual({
    project: "shop",
    title: "Shop",
    running: false,
    queued: 2,
    open: 0,
  });
});

test("an entry that is not the project's to start is refused, and stays as it was", async () => {
  const unmarked = await feedback("Not marked either", shop, false);
  const other = await feedback("Also elsewhere", elsewhere);
  expect((await start("none")).status).toBe(404);
  expect((await start(unmarked)).status).toBe(409);
  expect((await start(other)).status).toBe(409);
  expect((await api.get(`/api/feedback/${other}`)).body.status).toBe("open");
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
  expect((await api.get(`/api/feedback/${cart}`)).body).toMatchObject({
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

test("settings are the workspace's own over the defaults, and null takes one back", async () => {
  const read = async (workspace: string): Promise<Answer["body"]> =>
    (await api.get(`/api/orchestrator/settings?workspace=${workspace}`)).body;
  expect(await read("other")).toEqual({
    workspace: "other",
    own: {},
    effective: { maxActive: 3, cooldownSeconds: 60, harnessProfile: "harness:pi" },
  });
  const set = await settings({ maxActive: 5, harnessProfile: "harness:claude" });
  expect(set.body).toEqual(await read("main"));
  expect(set.body).toMatchObject({
    own: { maxActive: 5, harnessProfile: "harness:claude" },
    effective: { maxActive: 5, harnessProfile: "harness:claude" },
  });
  const written = async (): Promise<Record<string, unknown>> =>
    (await corvi.json("config.json")).workspaces[0].settings;
  expect(await written()).toMatchObject({
    orchestratorMaxActive: 5,
    orchestratorHarnessProfile: "harness:claude",
  });
  await settings({ cooldownSeconds: 7 });
  expect(await written()).toMatchObject({ orchestratorCooldownSeconds: 7 });
  const back = await settings({ maxActive: null, cooldownSeconds: null, harnessProfile: null });
  expect(back.body.effective).toMatchObject({ maxActive: 3, harnessProfile: "harness:pi" });
  const before = await written();
  expect(before).not.toHaveProperty("orchestratorMaxActive");
  expect(before).not.toHaveProperty("orchestratorCooldownSeconds");
  for (const wrong of [
    { maxActive: 0 },
    { maxActive: 1.5 },
    { cooldownSeconds: -1 },
    { maxOpen: "many" },
    { harnessProfile: "workspace:nobody" },
  ])
    expect({ wrong, status: (await settings(wrong)).status }).toEqual({ wrong, status: 400 });
  expect(await written()).toEqual(before);
});

test("a project's agent is started in its folder, and told again when it runs already", async () => {
  const pane = async (): Promise<Answer["body"]> => (await api.get(`/api/orchestrator/pane${project}`)).body;
  expect(await pane()).toEqual({ workspace: "main", project: "shop", running: false });
  expect((await api.get(`/api/orchestrator/pane/screen${project}`)).status).toBe(404);
  const first = await api.post(`/api/orchestrator/pane${project}`);
  expect(first.status).toBe(201);
  expect(first.body).toMatchObject({ project: "shop", running: true, harness: "harness:pi" });
  const agent = await agentOf("projects/shop");
  expect(agent.window).toMatchObject({ id: first.body.window, label: "Project agent" });
  expect(agent.cwd).toBe(join(corvi.root(), "projects", "main", "shop"));
  expect(agent.args).toHaveLength(2);
  expect(agent.args[1]).toContain("PROJECT.md");
  await until(
    async () => (await api.get(`/api/orchestrator/pane/screen${project}`)).body.screen[0],
    "pi is ready",
  );
  // The same words are typed into the one that runs: as one paste, then the key that sends it.
  const again = await api.post(`/api/orchestrator/pane${project}`);
  expect(again.body.window).toBe(first.body.window);
  await until(agent.typed, `\x15\x1b[200~${agent.args[1]}\x1b[201~\r`);
  expect(await windowsOf(api, "projects/shop").list()).toHaveLength(1);
  await reporterIn(corvi.root(), agent.env)("waiting", "--name", "pi", "--reason", "input");
  expect((await pane()).agentStatus).toBe("waiting");
  const { projects } = (await api.get("/api/orchestrator/overview?workspace=main")).body;
  expect(projects.find((one: { project: string }) => one.project === "shop")).toMatchObject({
    running: true,
    agentStatus: "waiting",
  });
  // It is still known as the project's agent by the next server, and gone with its window.
  await corvi.restart();
  expect(await pane()).toMatchObject({ running: true, window: first.body.window });
  await windowsOf(api, "projects/shop").act("close", { window: first.body.window });
  await until(async () => (await pane()).running, false);
});
