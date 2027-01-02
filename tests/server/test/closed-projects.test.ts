/** Closing a project puts it away with its changes, and opening it brings all of that back. */
import { beforeAll, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import type { Answer } from "../src/api.ts";
import { corviIn } from "../src/cli.ts";
import { git, repositoryWithRemote } from "../src/repositories.ts";
import { suite } from "../src/suite.ts";
import { until } from "@corvi/test-support/wait";
import { shellEnv, standInAgents, windowsOf } from "../src/terminals.ts";

const corvi = suite("suite-closed-projects", {
  env: shellEnv,
  before: standInAgents,
  config: {
    workspaces: [
      { id: "main", name: "Main", settings: { orchestratorMaxActive: 1, orchestratorCooldownSeconds: 0 } },
      { id: "side", name: "Side" },
    ],
  },
});
const { api } = corvi;
const cli = corviIn(corvi.root);

let shop = "";
let folder = "";
let entry = "";
beforeAll(async () => {
  shop = await repositoryWithRemote(corvi.root(), "shop");
  const made = await api.post("/api/projects", { title: "Shop", repositories: [shop] });
  expect(made.status).toBe(201);
  folder = made.body.path;
  expect((await api.post("/api/projects", { title: "Open" })).status).toBe(201);
  for (const change of [
    { id: "IN", project: "shop" },
    { id: "BESIDE", project: "open" },
    { id: "ALONE" },
    // A project of this name in another workspace is another one.
    { id: "THERE", workspace: "side" },
  ])
    expect((await api.post("/api/changes", { ...change })).status).toBe(201);
  const questions = [
    {
      question: "Which?",
      header: "Way",
      options: [
        { label: "A", description: "a", recommended: true },
        { label: "B", description: "b" },
      ],
    },
  ];
  expect((await api.post("/api/changes/IN/questions", { questions })).status).toBe(201);
  const about = { repositories: [{ path: shop, location: "new", branch: { kind: "change" } }] };
  entry = (await api.post("/api/feedback", { description: "Fix the cart", project: "shop", ...about })).body
    .id;
  await api.post("/api/feedback", { description: "About nothing", project: "open" });
});

const patch = (body: object, id = "shop"): Promise<Answer> => api.patch(`/api/projects/${id}`, body);
const close = (more: object = {}): Promise<Answer> => patch({ archived: true, ...more });
const open = async (): Promise<void> => {
  const opened = await patch({ archived: false });
  expect(opened.status).toBe(200);
  expect(opened.body.archived).toBe(false);
};
const closedIn = async (): Promise<unknown> =>
  (await corvi.json("config.json")).workspaces.map(
    (one: { closedProjects?: string[] }) => one.closedProjects ?? [],
  );

/** What a client sees of everything that belongs to projects. */
const seen = async (): Promise<object> => ({
  changes: (await api.get("/api/changes")).body.map((one: { id: string }) => one.id).sort(),
  questions: (await api.get("/api/questions?workspace=*")).body.open,
  pointers: Object.keys((await api.get("/api/workflow-pointers")).body).sort(),
  feedback: (await api.get("/api/feedback?workspace=main")).body.entries
    .map((one: { description: string }) => one.description)
    .sort(),
});

test("closing hides a project with its changes, questions and feedback, and opening brings the same back", async () => {
  const before = await seen();
  expect(before).toMatchObject({
    changes: ["ALONE", "BESIDE", "IN", "THERE"],
    questions: 1,
    feedback: ["About nothing", "Fix the cart"],
  });
  const { revision, approvals } = (await api.get("/api/projects/shop")).body;
  expect(approvals).toBe(0);
  const events = await corvi.events();
  expect((await close()).body).toMatchObject({ id: "shop", archived: true });
  for (const name of ["projects", "changes", "questions", "feedback"])
    await events.next(({ event }) => event === name);
  expect(await closedIn()).toEqual([["shop"], []]);
  expect(await seen()).toMatchObject({
    changes: ["ALONE", "BESIDE", "THERE"],
    questions: 0,
    feedback: ["About nothing"],
  });
  // It is not finished, so nobody is told that it was left out for that.
  expect((await api.get("/api/feedback?workspace=main&finished=0")).body.leftOut).toBe(0);
  // It is still in the list, and each thing in it is found by its id.
  expect((await api.get("/api/projects")).body.projects).toContainEqual(
    expect.objectContaining({ id: "shop", archived: true }),
  );
  expect((await api.get("/api/changes/IN")).body.project).toBe("shop");
  expect((await api.get(`/api/feedback/${entry}?workspace=main`)).status).toBe(200);
  // Its own file says nothing of it: other computers have that too.
  expect((await api.get("/api/projects/shop")).body.revision).toBe(revision);

  // Once more changes nothing.
  expect((await close()).status).toBe(200);
  expect(await closedIn()).toEqual([["shop"], []]);
  await open();
  await open();
  expect(await closedIn()).toEqual([[], []]);
  expect(await seen()).toEqual(before);
});

test("nothing new begins in a closed project", async () => {
  expect((await close()).status).toBe(200);
  const refused: [string, object][] = [
    ["/api/projects/shop/terminal/windows", { action: "new" }],
    ["/api/projects/shop/harness-window", { harness: "pi" }],
    ["/api/changes/IN/terminal/windows", { action: "new" }],
    ["/api/changes/IN/harness-window", { harness: "pi" }],
    ["/api/changes/IN/subagents", { from: "user", profile: "workspace:reviewer", prompt: "x" }],
    ["/api/changes/IN/prompts", { key: "workspace:x" }],
    ["/api/changes", { id: "NEW", project: "shop" }],
  ];
  for (const [path, body] of refused) {
    const { status, body: answer } = await api.post(path, body);
    expect([path, status, answer.error]).toEqual([path, 400, expect.stringContaining("closed")]);
  }
  expect((await api.patch("/api/changes/ALONE", { project: "shop" })).status).toBe(400);
  expect((await cli(["terminal", "new", "--change", "IN"])).code).not.toBe(0);
  await open();
});

test("an inactive change goes on only once its project is open", async () => {
  expect((await api.post("/api/changes/IN/deactivate", {})).status).toBe(200);
  await close();
  const refused = await api.post("/api/changes/IN/activate", { startAgent: true });
  expect([refused.status, refused.body.error]).toEqual([400, expect.stringContaining("closed")]);
  await open();
  expect((await api.get("/api/changes/IN")).body.state).toBe("Inactive");
  expect((await api.post("/api/changes/IN/activate", {})).status).toBe(200);
});

test("closing is refused while terminals are open in it or its changes, unless they may be ended", async () => {
  const own = windowsOf(api, "projects/shop");
  const inside = windowsOf(api, "changes/IN");
  const beside = windowsOf(api, "changes/BESIDE");
  for (const one of [own, inside, beside]) await one.open();
  const refused = await close();
  expect(refused.status).toBe(409);
  expect(refused.body.error).toContain("2 terminals");
  expect((await api.get("/api/projects/shop")).body.archived).toBe(false);
  expect(await own.list()).toHaveLength(1);
  // What is refused changes nothing, also of what was sent with it.
  const { revision, title } = (await api.get("/api/projects/shop")).body;
  expect((await close({ revision, title: "Other" })).status).toBe(409);
  expect((await api.get("/api/projects/shop")).body.title).toBe(title);

  expect((await close({ endTerminals: true })).body.archived).toBe(true);
  const all = (await api.get("/api/terminals")).body;
  expect(all).not.toHaveProperty("IN");
  expect(all.BESIDE).toHaveLength(1);
  expect(await inside.list()).toEqual([]);
  await open();
  expect(await own.list()).toEqual([]);
  expect((await own.act("new")).status).toBe(200);
  await close({ endTerminals: true });
  await open();
});

test("closing it once more ends what is left in it, as after a server that stopped halfway", async () => {
  const inside = windowsOf(api, "changes/IN");
  await inside.open();
  const config = await corvi.json("config.json");
  config.workspaces[0].closedProjects = ["shop"];
  await corvi.write("config.json", JSON.stringify(config));
  await until(async () => (await api.get("/api/projects/shop")).body.archived, true);
  expect((await close()).status).toBe(200);
  expect(await inside.list()).toHaveLength(1);
  expect((await close({ endTerminals: true })).status).toBe(200);
  expect(await inside.list()).toEqual([]);
  await open();
});

test("what starts just as a project closes does not go on in it", async () => {
  const own = windowsOf(api, "projects/shop");
  const inside = windowsOf(api, "changes/IN");
  const checker = "workspaces/main/subagents/checker.subagent.md";
  await corvi.write(checker, "---\nlabel: Checker\nharness: pi\n---\n{prompt}\n");
  const starts: [string, object][] = [
    ["/api/projects/shop/harness-window", { harnessProfile: "harness:pi" }],
    ["/api/changes/IN/harness-window", { harnessProfile: "harness:pi" }],
    ["/api/changes/IN/subagents", { from: "user", profile: "checker", prompt: "x" }],
  ];
  for (let round = 0; round < 24; round++) {
    const starting = starts.map(([path, body]) => api.post(path, body));
    // A start takes some milliseconds, and each round closes at another moment of that.
    await Bun.sleep((round % 6) / 2);
    expect((await close({ endTerminals: true })).status).toBe(200);
    for (const { status } of await Promise.all(starting)) expect([200, 201, 400]).toContain(status);
    expect([await own.list(), await inside.list()]).toEqual([[], []]);
    await open();
  }
  await rm(join(corvi.root(), checker));
});

test("a change that is still being made starts nothing once its project is closed", async () => {
  await corvi.write(
    "workspaces/main/slow.script.md",
    "---\nlabel: Slow\ntarget: new\nonCreate: true\n---\nsleep 60\n",
  );
  const checkouts = [{ path: shop, location: "new", branch: { kind: "change" } }];
  const making = api.post("/api/changes", { id: "LATE", project: "shop", checkouts });
  await until(async () => existsSync(join(corvi.root(), "changes", "LATE", "change.json")), true);
  expect((await close({ endTerminals: true })).status).toBe(200);
  // Its setup script did not run, and the answer says so.
  expect(JSON.stringify((await making).body)).toContain("is closed");
  expect(await windowsOf(api, "changes/LATE").list()).toEqual([]);
  await rm(join(corvi.root(), "workspaces/main/slow.script.md"));
  await open();
});

test("a project whose file does not read closes and opens too", async () => {
  const file = join(folder, "PROJECT.md");
  const text = await Bun.file(file).text();
  await Bun.write(file, "---\ntitle: [\n");
  expect((await close()).body).toMatchObject({ archived: true, problem: expect.any(String) });
  await open();
  expect(await Bun.file(file).text()).toBe("---\ntitle: [\n");
  await Bun.write(file, text);
});

test("its files are committed once more as it closes, and rest from then on", async () => {
  await Bun.write(join(folder, "notes.md"), "One.\n");
  expect((await close()).status).toBe(200);
  expect(await git(folder, "status", "--porcelain")).toBe("");
  expect(await git(folder, "show", "--name-only", "--format=")).toContain("notes.md");
  // Nobody edits them through Corvi either.
  const root = { _tag: "project", workspace: "main", project: "shop" };
  expect((await api.post("/api/files/create", { root, file: "more.md", content: "x" })).status).not.toBe(200);
  await open();
});

test("a save of the settings leaves closed what is closed, whatever it says", async () => {
  expect((await close()).status).toBe(200);
  const { file } = (await api.get("/api/settings")).body;
  const without = file.workspaces.map(({ closedProjects: _, ...one }: Record<string, unknown>) => one);
  for (const workspaces of [without, without.map((one: object) => ({ ...one, closedProjects: ["open"] }))]) {
    expect((await api.put("/api/settings", { ...file, workspaces })).status).toBe(200);
    expect(await closedIn()).toEqual([["shop"], []]);
  }
  await open();
});

test("the changes of a closed project take no slot, and its feedback is nobody's to miss", async () => {
  const overview = async (): Promise<Answer["body"]> =>
    (await api.get("/api/orchestrator/overview?workspace=main")).body;
  expect(
    (await api.patch(`/api/feedback/${entry}?workspace=main`, { pickup: { workflow: "feature" } })).status,
  ).toBe(200);
  expect(await overview()).toMatchObject({
    uncovered: [],
    projects: expect.arrayContaining([expect.objectContaining({ project: "shop", queued: 1 })]),
  });
  expect((await close()).status).toBe(200);
  const now = await overview();
  expect(now.uncovered).toEqual([]);
  expect(now.projects.map((one: { project: string }) => one.project)).toEqual(["open"]);
  expect((await api.post("/api/orchestrator/start?workspace=main&project=shop", { entry })).status).toBe(400);
  await open();
});

test("the command line lists the closed ones only when asked", async () => {
  expect((await close()).status).toBe(200);
  const { out } = await cli(["project", "list", "--workspace", "main"]);
  expect(out).not.toContain("shop");
  // Nobody takes it for all of them.
  expect(out).toEndWith("left out: 1 closed (--closed gives them too)\n");
  expect((await cli(["project", "list", "--workspace", "main", "--closed"])).out).toContain(
    "shop\tShop (closed)",
  );
  expect((await cli(["project", "show", "shop", "--workspace", "main"])).out).toContain("closed:       yes");
  // It has a change, so an empty list would not be true.
  const changes = await cli(["change", "list", "--project", "shop", "--workspace", "main"]);
  expect([changes.code, changes.out]).toEqual([4, ""]);
  expect(changes.err).toContain("the project shop is closed");
  await open();
});

test("a new project is open, also under the name of a closed one that was deleted", async () => {
  expect((await api.post("/api/projects", { title: "Again" })).status).toBe(201);
  expect((await patch({ archived: true }, "again")).status).toBe(200);
  await rm(join(corvi.root(), "projects", "main", "again"), { recursive: true });
  const made = await api.post("/api/projects", { title: "Again" });
  expect(made.body).toMatchObject({ id: "again", archived: false });
  expect(existsSync(made.body.path)).toBe(true);
});

test("a project is made also while the settings do not read", async () => {
  const text = await Bun.file(join(corvi.root(), "config.json")).text();
  await corvi.write("config.json", "{");
  const made = await api.post("/api/projects", { title: "Meanwhile" });
  await corvi.write("config.json", text);
  expect(made.status).toBe(201);
});

test("closed and open are the same after a restart", async () => {
  expect((await close()).status).toBe(200);
  await corvi.restart();
  expect((await api.get("/api/projects/shop")).body.archived).toBe(true);
  expect(await seen()).toMatchObject({ changes: ["ALONE", "BESIDE", "THERE"] });
  await open();
});
