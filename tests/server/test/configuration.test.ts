/** Configuration files: what a workspace's and a repository's say, what is wrong with them, what names
 * them, and the skills copied in from elsewhere. */
import { beforeAll, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { lstat, readFile, rm, symlink } from "node:fs/promises";
import { join } from "node:path";
import type { Answer } from "../src/api.ts";
import { repository } from "../src/repositories.ts";
import { suite } from "../src/suite.ts";

const CHANGE = "CONFIG-1";
const AT = "workspaces/home/";
const step = (label: string): string => `---\nlabel: ${label}\nkind: agent\n---\nDo it.\n`;
const template = (label: string, uses: string): string =>
  `# Kept as it is\nlabel: ${label}\nsteps:\n  - { id: a, step: ${uses}, position: { x: 0, y: 0 } }\nedges: []\n`;
const profile = (label: string, base = "pi"): string => `---\nlabel: ${label}\nharness: ${base}\n---\n`;
const skill = (name: string): string =>
  `---\nname: ${name}\ndescription: What ${name} does.\n---\n\nDo ${name}.\n`;

const files: Record<string, string> = {
  [`${AT}workflow-steps/check.step.md`]: step("Check"),
  [`${AT}workflow-templates/flow.workflow.yaml`]: template("Flow", "check"),
  [`${AT}workflow-templates/off.workflow.yaml`]: `enabled: false\n${template("Off", "check")}`,
  [`${AT}harnesses/env.harness.md`]: profile("Env"),
  [`${AT}harnesses/group/inner.harness.md`]: profile("Inner"),
  [`${AT}harnesses/kept.harness.md`]: profile("Kept"),
  [`${AT}subagents/worker.subagent.md`]:
    "---\nlabel: Worker\nharness: pi\nbasedOnHarnessProfile: kept\n---\nWork.\n",
  [`${AT}notes.md`]: "not a configuration file",
  [`${AT}skills/review/SKILL.md`]: skill("review"),
  [`${AT}skills/review/helper.prompt.md`]: "---\nlabel: The skill's own\n---\nHi.\n",
  "claude/skills/summarize/SKILL.md": skill("summarize"),
  "claude/skills/summarize/more.txt": "comes along",
  "claude/skills/review/SKILL.md": skill("review"),
  "claude/skills/no-skill/README.md": "none",
  "elsewhere/linked/SKILL.md": skill("linked"),
  "secret/key.prompt.md": "---\nlabel: SECRET\n---\nx\n",
};

const corvi = suite("suite-configuration", {
  config: {
    workspaces: [
      {
        id: "home",
        name: "Home",
        settings: {
          harnessProfileDefaults: {
            user: "workspace:harnesses/env",
            subagents: "workspace:harnesses/group/inner",
          },
        },
      },
      { id: "far", name: "Far", remote: { url: "http://127.0.0.1:9", workspace: "default" } },
    ],
  },
  before: async (root) => {
    for (const [path, text] of Object.entries(files)) await Bun.write(join(root, path), text);
    await symlink(join(root, "elsewhere/linked"), join(root, "claude/skills/linked"));
    await symlink(join(root, "secret/key.prompt.md"), join(root, AT, "leak.prompt.md"));
    await symlink(join(root, "secret"), join(root, AT, "out"));
  },
});
const { api } = corvi;

const ROOT = { _tag: "workspace", workspace: "home" };
const OF_HOME = "root=workspace&workspace=home";
let repo: string;
const inRepo = (): object => ({ _tag: "checkout", change: CHANGE, repo });
const ofRepo = (): string => new URLSearchParams({ root: "checkout", change: CHANGE, repo }).toString();

type Entry = {
  path: string;
  type: string;
  key: string;
  label?: string;
  enabled?: false;
  problems?: string[];
  builtin?: object;
  text?: string;
};
const index = async (
  of = OF_HOME,
): Promise<{ files: Entry[]; skills?: { path: string; name: string }[] }> => {
  const answer = await api.get(`/api/config/index?${of}`);
  expect(answer.status).toBe(200);
  return answer.body;
};
const entry = async (path: string, of = OF_HOME): Promise<Entry | undefined> =>
  (await index(of)).files.find((file) => file.path === path);
type Reference = { holder: string; where: string; value: string; rewritten: string };
const references = async (from: string, to?: string, of = OF_HOME): Promise<Reference[]> => {
  const query = new URLSearchParams({ from, ...(to === undefined ? {} : { to }) });
  return (await api.get(`/api/config/references?${of}&${query}`)).body.references;
};
const move = (from: string, to: string, rewrite: boolean, root: object = ROOT): Promise<Answer> =>
  api.post("/api/config/move", { root, from, to, rewrite });

beforeAll(async () => {
  repo = await repository(corvi.root(), "alpha");
  const made = await api.post("/api/changes", {
    id: CHANGE,
    workflow: "",
    checkouts: [{ path: repo, location: "new", branch: { kind: "change" } }],
  });
  expect(made.status).toBe(201);
  const chosen = { userHarnessProfile: "workspace:harnesses/env" };
  expect((await api.patch(`/api/changes/${CHANGE}`, chosen)).status).toBe(200);
}, 60_000);

test("every typed file has a key and a label, and says what is wrong or off", async () => {
  expect(await entry("workflow-templates/flow.workflow.yaml")).toEqual({
    path: "workflow-templates/flow.workflow.yaml",
    type: "workflow",
    id: "workflow-templates/flow",
    key: "workspace:workflow-templates/flow",
    label: "Flow",
  } as Entry);
  expect((await entry("workflow-templates/off.workflow.yaml"))?.enabled).toBe(false);
  expect(await entry("notes.md")).toBeUndefined();

  await corvi.write(`${AT}workflow-templates/lost.workflow.yaml`, template("Lost", "nowhere"));
  await corvi.write(`${AT}harnesses/unread.harness.md`, "no frontmatter");
  expect((await entry("workflow-templates/lost.workflow.yaml"))?.problems?.join()).toContain("nowhere");
  expect((await entry("harnesses/unread.harness.md"))?.problems).not.toBeEmpty();
});

test("a name that finds no file is said with its place in the file first", async () => {
  const lost = {
    "subagents/lost.subagent.md": "---\nlabel: Lost\nharness: pi\nbasedOnHarnessProfile: gone\n---\nWork.\n",
    "principles/first.principle.md": "---\nsummary: First.\n---\n",
    "principles/lost.decision.md":
      "---\nsummary: Lost.\nfrom:\n  - { id: first, because: x }\n  - { id: gone, because: x }\n---\n",
    "workflow-templates/lost-twice.workflow.yaml":
      "label: Lost\nsteps:\n  - { id: a, step: gone }\n  - { id: b, workflow: gone }\nedges: []\n",
  };
  for (const [path, text] of Object.entries(lost)) await corvi.write(`${AT}${path}`, text);
  const problems = async (path: keyof typeof lost): Promise<string[] | undefined> =>
    (await entry(path))?.problems;
  expect(await problems("subagents/lost.subagent.md")).toEqual([
    'basedOnHarnessProfile: no harness profile "gone"',
  ]);
  expect(await problems("principles/lost.decision.md")).toEqual([
    'from[1].id: no principle or decision "gone"',
  ]);
  expect(await problems("workflow-templates/lost-twice.workflow.yaml")).toEqual([
    'steps[0].step: no workflow step "gone"',
    'steps[1].workflow: no workflow template "gone"',
  ]);
});

test("a workflow without steps says so, and is not offered to a change", async () => {
  await corvi.write(`${AT}workflow-templates/empty.workflow.yaml`, "label: Empty\nsteps: []\nedges: []\n");
  expect((await entry("workflow-templates/empty.workflow.yaml"))?.problems?.join()).toContain(
    "at least one step",
  );
  const { templates } = (await api.get(`/api/changes/${CHANGE}/workflow/library`)).body;
  const keys = templates.map(({ key }: { key: string }) => key);
  expect(keys).toContain("workspace:workflow-templates/flow");
  expect(keys).not.toContain("workspace:workflow-templates/empty");
});

test("a file's text comes only for the types that are asked for", async () => {
  const { files: asked } = await index(`${OF_HOME}&textOf=step`);
  expect(asked.find(({ path }) => path === "workflow-steps/check.step.md")?.text).toBe(step("Check"));
  expect(asked.find(({ type }) => type === "harness")).not.toHaveProperty("text");
  expect((await api.get(`/api/config/index?${OF_HOME}&textOf=nothing`)).status).toBe(400);
});

test("a file outside the workspace is not one of its files, whatever leads to it", async () => {
  const { files: listed } = await index();
  expect(JSON.stringify(listed)).not.toContain("SECRET");
  expect(listed.map(({ path }) => path)).not.toContain("leak.prompt.md");
  expect(listed.some(({ path }) => path.startsWith("out/"))).toBe(false);
});

test("a copy of an example says so in whichever folder it is, and whether it was changed", async () => {
  const shipped = (await api.get("/api/files/read?root=builtin&file=plan.step.md")).body.text;
  expect((await entry("plan.step.md"))?.builtin).toEqual({ key: "builtin:plan", same: true });
  expect((await move("plan.step.md", "workflow-steps/plan.step.md", false)).status).toBe(200);
  expect((await entry("workflow-steps/plan.step.md"))?.builtin).toEqual({ key: "builtin:plan", same: true });
  await corvi.write(`${AT}workflow-steps/plan.step.md`, `${shipped}\nOurs.\n`);
  expect((await entry("workflow-steps/plan.step.md"))?.builtin).toEqual({ key: "builtin:plan", same: false });
  expect((await entry("workflow-steps/check.step.md"))?.builtin).toBeUndefined();
});

test("what Corvi ships is copied into a workspace, and never over a file of its own", async () => {
  const copy = (body: object): Promise<Answer> => api.post("/api/config/builtins", body);
  const bare = { _tag: "workspace", workspace: "bare" };
  const { file: settings } = (await api.get("/api/settings")).body;
  const added = { ...settings, workspaces: [...settings.workspaces, { id: "bare", name: "Bare" }] };
  expect((await api.put("/api/settings", added)).status).toBe(200);
  // A workspace that was made without them has none, and is offered none.
  expect((await index("root=workspace&workspace=bare")).files).toEqual([]);
  const empty = (await api.get("/api/harness-profiles?workspace=bare")).body.harnessProfiles;
  expect(empty.every(({ key }: { key: string }) => key.startsWith("harness:"))).toBe(true);
  expect((await copy({ root: bare, file: "plan.step.md" })).body).toEqual({ copied: ["plan.step.md"] });
  expect((await copy({ root: bare, file: "plan.step.md" })).status).toBe(409);
  expect((await copy({ root: bare, file: "nothing.step.md" })).status).toBe(404);
  expect((await copy({ root: inRepo(), file: "plan.step.md" })).status).toBe(400);
  await corvi.write("workspaces/bare/plan.step.md", step("Ours"));
  const { copied } = (await copy({ root: bare })).body;
  expect(copied).toContain("feature.workflow.yaml");
  expect(copied).not.toContain("plan.step.md");
  expect(await corvi.file("workspaces/bare/plan.step.md")).toBe(step("Ours"));
  expect((await copy({ root: bare })).body).toEqual({ copied: [] });
  // One that was taken away stays away until somebody asks for it.
  const old = "workspaces/home/workflow-steps/plan.step.md";
  expect((await copy({ root: ROOT, file: "plan.step.md" })).status).toBe(409);
  expect(await corvi.file(old)).toContain("Ours.");
});

test("a move takes along what names the file: another file, a setting, a change", async () => {
  const from = "workflow-steps/check.step.md";
  const to = "workflow-steps/qa/verify.step.md";
  const named = await references(from, to);
  expect(named.map(({ holder, value }) => [holder, value])).toEqual([
    ["file", "check"],
    ["file", "check"],
  ]);
  expect((await move(from, to, true)).body).toEqual({ file: to, rewritten: 2 });
  // The rest of the file stays as someone wrote it.
  expect(await corvi.file(`${AT}workflow-templates/flow.workflow.yaml`)).toBe(
    template("Flow", named[0]!.rewritten),
  );
  expect((await entry("workflow-templates/flow.workflow.yaml"))?.problems).toBeUndefined();

  // So do the prompt and the script of a step.
  await corvi.write(`${AT}prompts/see.prompt.md`, "---\nlabel: See\n---\nSee.\n");
  await corvi.write(`${AT}scripts/tests.script.md`, "---\nlabel: Tests\n---\ntrue\n");
  const uses = `${AT}uses.workflow.yaml`;
  const steps = "steps:\n  - { id: a, prompt: see } # first\n  - { id: b, script: tests }\nedges: []\n";
  await corvi.write(uses, steps);
  expect((await move("prompts/see.prompt.md", "prompts/look.prompt.md", true)).body.rewritten).toBe(1);
  expect((await move("scripts/tests.script.md", "scripts/checks.script.md", true)).body.rewritten).toBe(1);
  expect(await corvi.file(uses)).toMatch(/prompt: "?look"? } # first[^]*script: "?checks"? /);
  await rm(join(corvi.root(), uses));

  const [profileFrom, profileTo] = ["harnesses/env.harness.md", "harnesses/renamed.harness.md"];
  const holders = (await references(profileFrom, profileTo)).map(({ holder }) => holder);
  expect(holders.sort()).toEqual(["change", "setting"]);
  expect((await move(profileFrom, profileTo, true)).body.rewritten).toBe(2);
  const renamed = "workspace:harnesses/renamed";
  const settingOf = (workspaces: { id: string; settings?: { harnessProfileDefaults: object } }[]): object =>
    workspaces.find(({ id }) => id === "home")!.settings!.harnessProfileDefaults;
  expect(settingOf((await corvi.json("config.json")).workspaces)).toMatchObject({ user: renamed });
  expect(settingOf((await api.get("/api/workspaces")).body.workspaces)).toMatchObject({ user: renamed });
  expect((await corvi.json("changes", CHANGE, "change.json")).userHarnessProfile).toBe(renamed);
});

test("a folder moves with all its files, and what names them", async () => {
  expect((await move("harnesses/group", "harnesses/team", true)).body.rewritten).toBe(1);
  expect(await corvi.file(`${AT}harnesses/team/inner.harness.md`)).toBe(profile("Inner"));
  const [home] = (await corvi.json("config.json")).workspaces;
  expect(home.settings.harnessProfileDefaults.subagents).toBe("workspace:harnesses/team/inner");
});

test("a move that leaves the references says so in the index", async () => {
  expect((await move("harnesses/kept.harness.md", "harnesses/moved.harness.md", false)).body.rewritten).toBe(
    0,
  );
  const worker = `${AT}subagents/worker.subagent.md`;
  expect(await corvi.file(worker)).toBe(files[worker]!);
  expect((await entry("subagents/worker.subagent.md"))?.problems?.join()).toContain("kept");
  // With no new place, what names a file is what a deletion would break.
  expect((await references("harnesses/team/inner.harness.md")).map(({ holder }) => holder)).toEqual([
    "setting",
  ]);
});

test("a move is held to the rules of any file, and changes nothing when it is refused", async () => {
  const from = "harnesses/moved.harness.md";
  expect((await move(from, "harnesses/renamed.harness.md", true)).status).toBe(409);
  for (const to of ["../moved.harness.md", "out/moved.harness.md", "harnesses/a:b.harness.md"])
    expect([to, (await move(from, to, true)).status]).toEqual([to, 400]);
  expect((await move("harnesses/nothing.harness.md", "harnesses/x.harness.md", true)).status).toBe(404);
  expect(await corvi.file(`${AT}${from}`)).toBe(profile("Kept"));
  expect((await api.post("/api/config/move", { root: ROOT, from })).status).toBe(400);
});

test("a repository's configuration is its .corvi folder, and its principles and decisions in docs", async () => {
  const base = `changes/${CHANGE}/alpha`;
  await corvi.write(`${base}/.corvi/prompts/ours.prompt.md`, "---\nlabel: Ours\n---\nHi.\n");
  await corvi.write(`${base}/docs/simple.principle.md`, "---\nlabel: Simple\n---\nKeep it simple.\n");
  await corvi.write(`${base}/docs/ours.prompt.md`, "---\nlabel: Not here\n---\nHi.\n");
  await corvi.write(`${base}/src/ours.prompt.md`, "---\nlabel: Nor here\n---\nHi.\n");
  const { files: listed } = await index(ofRepo());
  expect(listed.map(({ path, type }) => [path, type])).toEqual(
    expect.arrayContaining([
      [".corvi/prompts/ours.prompt.md", "prompt"],
      ["docs/simple.principle.md", "principle"],
    ]),
  );
  expect(listed).toHaveLength(2);
  // What a change sees of all of it, by key.
  const seen = await api.get(`/api/changes/${CHANGE}/config/index`);
  expect(seen.status).toBe(200);
  expect(seen.text).toContain("harnesses/renamed");
  expect(seen.text).toContain("prompts/ours");
});

test("a place without configuration has none, and one that is not there is refused", async () => {
  expect(await index(`root=change&change=${CHANGE}`)).toEqual({ files: [] });
  expect((await api.get("/api/config/index?root=workspace&workspace=nowhere")).status).toBe(404);
  // Its own server has the files of a remote workspace.
  expect((await api.get("/api/config/index?root=workspace&workspace=far")).status).toBe(400);
  expect((await api.get("/api/config/index")).status).toBe(400);
  expect((await api.get(`/api/config/references?${OF_HOME}`)).status).toBe(400);
});

test("a repository's old folder of actions is taken apart when asked", async () => {
  const base = `changes/${CHANGE}/alpha/.corvi`;
  const present = async (of = ofRepo()): Promise<boolean> =>
    (await api.get(`/api/config/actions-folder?${of}`)).body.present;
  expect(await present()).toBe(false);
  await corvi.write(
    `${base}/actions/review/test.script.md`,
    "---\nlabel: Test\nkind: command\n---\nbun test\n",
  );
  await corvi.write(`${base}/actions/ours.prompt.md`, "---\nlabel: Old\n---\nOne.\n");
  expect(await present()).toBe(true);
  expect(await present(OF_HOME)).toBe(false);
  expect((await api.post("/api/config/actions-folder", { root: ROOT })).status).toBe(400);
  const split = await api.post("/api/config/actions-folder", { root: inRepo() });
  expect(split.body).toEqual({
    moved: [{ from: "actions/review/test.script.md", to: "scripts/review/test.script.md" }],
    // Its place is taken by the prompt that was there already.
    left: [{ path: "actions/ours.prompt.md", why: expect.any(String) }],
  });
  expect(await corvi.file(`${base}/scripts/review/test.script.md`)).toBe("---\nlabel: Test\n---\nbun test\n");
  expect(existsSync(join(corvi.root(), base, "actions/review"))).toBe(false);
  expect(await corvi.file(`${base}/prompts/ours.prompt.md`)).toContain("Ours");
});

test("a skill is a folder, listed once, and what is in it is its own", async () => {
  const { files: listed, skills } = await index();
  expect(skills).toEqual([
    expect.objectContaining({ path: "skills/review", name: "review", description: "What review does." }),
  ]);
  expect(listed.some(({ path }) => path.startsWith("skills/"))).toBe(false);
});

test("a program's own skills are copied in, one that is a link as what it leads to", async () => {
  const from = join(corvi.root(), "claude/skills");
  const offered = (await api.get(`/api/config/skills/importable?${OF_HOME}`)).body.skills as {
    folder: string;
    name: string;
    description?: string;
  }[];
  const ours = offered.filter(({ folder }) => folder === from);
  expect(ours.map(({ name }) => name).sort()).toEqual(["linked", "review", "summarize"]);
  expect(ours.find(({ name }) => name === "linked")?.description).toBe("What linked does.");

  const imported = (into: string, ...skills: { folder: string; name: string }[]): Promise<Answer> =>
    api.post("/api/config/skills/import", { root: ROOT, into, skills });
  const [summarize, linked, review] = ["summarize", "linked", "review"].map((name) => ({
    folder: from,
    name,
  }));
  expect((await imported("skills", summarize!, linked!)).body).toEqual({
    paths: ["skills/summarize", "skills/linked"],
  });
  const at = join(corvi.root(), AT, "skills");
  expect(await readFile(join(at, "summarize/more.txt"), "utf8")).toBe("comes along");
  expect((await lstat(join(at, "linked"))).isSymbolicLink()).toBe(false);
  expect(await readFile(join(at, "linked/SKILL.md"), "utf8")).toBe(skill("linked"));

  // A name that is taken: nothing of the request is copied.
  await corvi.write("claude/skills/extra/SKILL.md", skill("extra"));
  expect((await imported("skills", { folder: from, name: "extra" }, review!)).status).toBe(409);
  expect(existsSync(join(at, "extra"))).toBe(false);
  const refused: [string, { folder: string; name: string }][] = [
    ["skills", { folder: join(corvi.root(), "elsewhere"), name: "linked" }],
    ["skills", { folder: from, name: "../skills/summarize" }],
    ["skills", { folder: from, name: "no-skill" }],
    ["../escape", summarize!],
    ["out", summarize!],
    ["skills/review", summarize!],
  ];
  for (const [into, one] of refused)
    expect([into, one.name, (await imported(into, one)).status]).toEqual([into, one.name, 400]);
  expect(existsSync(join(corvi.root(), "secret/summarize"))).toBe(false);
  expect(existsSync(join(corvi.root(), "workspaces/escape"))).toBe(false);
});

test("a project is a place for configuration, between its changes' repositories and its workspace", async () => {
  const { path: folder } = (await api.post("/api/projects", { title: "Shop" })).body;
  const at = (path: string): string => join(folder, path);
  const inProject = { _tag: "project", workspace: "home", project: "shop" };
  const OF_SHOP = "root=project&workspace=home&project=shop";
  await Bun.write(join(corvi.root(), AT, "shared.harness.md"), profile("The workspace's"));
  await Bun.write(at("shared.harness.md"), profile("The project's"));
  await Bun.write(
    at("deep/worker.subagent.md"),
    "---\nlabel: W\nharness: pi\nbasedOnHarnessProfile: shared\n---\nx\n",
  );
  // A repository that somebody cloned into the project has configuration for itself.
  await Bun.write(at("cloned/.git/HEAD"), "ref: refs/heads/main\n");
  await Bun.write(at("cloned/other.harness.md"), profile("Not here"));
  const paths = (await index(OF_SHOP)).files.map(({ path }) => path).sort();
  expect(paths).toEqual(["deep/worker.subagent.md", "shared.harness.md"]);
  expect(await entry("shared.harness.md", OF_SHOP)).toMatchObject({
    key: "project:shared",
    label: "The project's",
  });

  const record = at("PROJECT.md");
  const text = (await Bun.file(record).text()).replace(
    "title: Shop",
    "title: Shop # ours\nharnessProfileDefaults:\n  user: project:shared\n  subagents: workspace:shared",
  );
  await Bun.write(record, text);
  const made = { id: "IN-SHOP", project: "shop", workflow: "" };
  expect((await api.post("/api/changes", made)).status).toBe(201);
  const chosen = { userHarnessProfile: "project:shared" };
  expect((await api.patch("/api/changes/IN-SHOP", chosen)).status).toBe(200);

  // What names the project's file is found in the project, its record and its changes, and written again.
  const [from, to] = ["shared.harness.md", "profiles/ours.harness.md"];
  const named = await references(from, to, OF_SHOP);
  expect(named.map(({ holder, value }) => `${holder} ${value}`).sort()).toEqual([
    "change project:shared",
    "file project:shared",
    "file shared",
  ]);
  expect((await move(from, to, true, inProject)).body).toEqual({ file: to, rewritten: 3 });
  const after = await Bun.file(record).text();
  expect(after).toContain("title: Shop # ours\n");
  expect(after).toContain("user: project:profiles/ours\n");
  expect(after).toContain("subagents: workspace:shared\n");
  expect((await corvi.json("changes", "IN-SHOP", "change.json")).userHarnessProfile).toBe(
    "project:profiles/ours",
  );
  expect((await entry("deep/worker.subagent.md", OF_SHOP))?.problems).toBeUndefined();

  // A move in the workspace takes the projects along that use it.
  expect((await move("shared.harness.md", "common.harness.md", true)).body.rewritten).toBe(1);
  expect(await Bun.file(record).text()).toContain("subagents: workspace:common\n");

  // Closing it puts its change out of sight, and not out of what is written again.
  expect((await api.patch("/api/projects/shop", { archived: true })).status).toBe(200);
  expect((await api.get("/api/changes")).body.map(({ id }: { id: string }) => id)).not.toContain("IN-SHOP");
  const again = await api.patch("/api/changes/IN-SHOP", { userHarnessProfile: "workspace:common" });
  expect(again.status).toBe(200);
  expect((await move("common.harness.md", "last.harness.md", true)).body.rewritten).toBe(2);
  expect(await Bun.file(record).text()).toContain("subagents: workspace:last\n");
  expect((await corvi.json("changes", "IN-SHOP", "change.json")).userHarnessProfile).toBe("workspace:last");
  expect((await api.patch("/api/projects/shop", { archived: false })).status).toBe(200);
});

test("a project's template can name a step by its key, and a change that gets it remembers the file", async () => {
  const { path: folder } = (await api.post("/api/projects", { title: "Keys" })).body;
  await Bun.write(join(folder, "plan.step.md"), step("The first"));
  await Bun.write(join(folder, "a/plan.step.md"), step("The second"));
  await Bun.write(join(folder, "keyed.workflow.yaml"), template("Keyed", '"project:plan"'));
  const OF_KEYS = "root=project&workspace=home&project=keys";
  expect((await entry("keyed.workflow.yaml", OF_KEYS))?.problems).toBeUndefined();
  const made = await api.post("/api/changes", {
    id: "KEYED",
    project: "keys",
    workflow: "project:keyed",
  });
  expect(made.status).toBe(201);
  const { workflow } = (await api.get("/api/changes/KEYED/workflow")).body;
  expect(workflow.steps[0]).toMatchObject({ label: "The first", step: "project:plan" });
});

test("what Corvi ships and the user's own skills can be copied into a project", async () => {
  const root = { _tag: "project", workspace: "home", project: "shop" };
  const OF_SHOP = "root=project&workspace=home&project=shop";
  const all = await api.post("/api/config/builtins", { root });
  expect(all.status).toBe(200);
  const files = (await index(OF_SHOP)).files.map(({ path }) => path);
  expect(all.body.copied).not.toBeEmpty();
  for (const path of all.body.copied) if (!path.includes("skills/")) expect(files).toContain(path);
  const imported = await api.post("/api/config/skills/import", {
    root,
    into: "skills",
    skills: [{ folder: join(corvi.root(), "claude/skills"), name: "summarize" }],
  });
  expect(imported.status).toBe(200);
  expect((await index(OF_SHOP)).skills?.map(({ name }) => name)).toContain("summarize");
});
