/** What an earlier Corvi left behind, converted once when the server starts. */
import { expect, test } from "bun:test";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { until } from "@corvi/test-support/wait";
import { git, remoteOf, repository, repositoryWithRemote } from "../src/repositories.ts";
import { suite } from "../src/suite.ts";

const createdAt = "2025-01-01T12:00:00.000Z";
const ENTRY = "20250101-120000-abcd";
/** An entry of when a project picked up those about its repositories. */
const entryOf = (id: string, more: object, repositories: string[] = []): Record<string, unknown> => ({
  id,
  kind: "issue",
  status: "done",
  source: "user",
  description: "x",
  tags: [],
  images: [],
  metadata: {
    workspace: "home",
    repositories: repositories.map((path) => ({ path, location: "new", branch: { kind: "change" } })),
    ...more,
  },
  createdAt,
  updatedAt: createdAt,
});
/** A workflow of when its steps moved a change from phase to phase. */
const PHASED = `label: Phased # ours
start: a
steps:
  - { id: a, label: A, phase: Ideation }
  - id: b
    label: B
    phase: Implementation
edges:
  - { from: a, to: b }
`;
const FAR = { url: "http://127.0.0.1:9", workspace: "work" };
const OLD: Record<string, unknown> = {
  // From when a script could wait for a slot: nothing runs it any more, so the user is told.
  "changes/OLD-1/queued-runs.json": { runs: [{ label: "Tests" }] },
  "changes/OLD-1/subagents/r-1/session.json": {
    id: "r-1",
    changeId: "OLD-1",
    profile: "builtin:reviewer",
    harnessProfileKey: "builtin:pi",
    label: "Reviewer",
    harness: "pi",
    createdAt,
  },
  "changes/OLD-1/change.json": {
    id: "OLD-1",
    branch: "OLD-1",
    workspace: "home",
    checkouts: [],
    createdAt,
    userHarness: "builtin:claude",
    mine: "kept",
  },
  "changes/PHASED/change.json": {
    id: "PHASED",
    branch: "PHASED",
    workspace: "home",
    checkouts: [],
    createdAt,
    startedAt: createdAt,
    state: "Verification",
  },
  "changes-archive/GONE/change.json": {
    id: "GONE",
    branch: "GONE",
    workspace: "home",
    checkouts: [],
    createdAt,
    completedAt: createdAt,
    state: "Cancelled",
    cancelledFrom: "Blocked",
  },
  [`workspaces-data/home/feedback/${ENTRY}.json`]: {
    id: ENTRY,
    kind: "idea",
    status: "open",
    source: "user",
    description: "Old entry",
    tags: [],
    images: [],
    pickup: { workflow: "builtin:feature" },
    metadata: { workspace: "home", repositories: ["/repo"] },
    createdAt,
    updatedAt: createdAt,
  },
  // The terminal of the standing agent can still be there. The next run of the schedule must not close it.
  "workspaces-data/home/schedules/shop/deps.json": {
    timing: "0 9 * * 1 UTC",
    since: createdAt,
    runs: [
      {
        at: createdAt,
        outcome: "started",
        window: "w2",
        standing: true,
        endedAt: createdAt,
        changes: ["OLD-1"],
      },
      { at: createdAt, outcome: "started", window: "w3" },
    ],
  },
};

/** Records of the CI, of when a job without a runner was "stopped" and its run "failed". */
const RUNS = "state/corvi/insights/ci-run/2026-12-30.jsonl";
const JOBS = "state/corvi/insights/ci-job/2026-12-30.jsonl";
/** The jobs of a run that was at it at midnight. */
const JOBS_AFTER = "state/corvi/insights/ci-job/2026-12-31.jsonl";
/** A line that was cut off inside a character. */
const CUT = Uint8Array.of(0x7b, 0xc3, 0x0a);
const record = (id: string, outcome: string, more: object = {}): object => ({
  id: `github:github.com/acme/shop:${id}`,
  at: "2026-12-30T23:29:44Z",
  outcome,
  ...more,
});
const STEPS = { duration: 60, queued: 2, steps: [{ name: "Test", outcome: "ok" }] };
const WAITED = { duration: 901, queued: 0, steps: [] };
const lined = (...all: (object | string)[]): string =>
  all.map((one) => `${typeof one === "string" ? one : JSON.stringify(one)}\n`).join("");

/** A schedule in another encoding: `é` is one byte. */
const LATIN = new Uint8Array(Buffer.from("---\ntitle: Caf\u00e9\ncron: 0 9 * * 1\n---\nx\n", "latin1"));

/** A project of when its own file said that it was put away. */
const ARCHIVED = "---\ntitle: Old # done\narchived: true\n---\nWas.\n";

/** The event log forgets what is older than a month. */
const createdToday = new Date().toISOString();

const corvi = suite("suite-migrations", {
  config: {
    harnessDefaults: { user: "builtin:claude" },
    orchestratorHarnessProfile: "builtin:pi",
    extensionSettings: { jira: { project: "OLD", token: "jira-s3cret" } },
    workspaces: [
      {
        id: "home",
        name: "Home",
        settings: {
          defaultWorkflow: "builtin:feature",
          harnessProfileDefaults: { subagents: "builtin:pi-bare" },
          orchestratorHarnessProfile: "workspace:mine",
          notifications: { "feedback.created": "toast" },
        },
      },
      { id: "away", name: "Away" },
      { id: "far", name: "Far", remote: { ...FAR, token: "far-s3cret" } },
    ],
    ownKey: { kept: true },
  },
  before: async (root) => {
    await Bun.write(`${root}/config.json.bak`, '{"extensionSettings":{"jira":{"token":"older-s3cret"}}}');
    for (const [path, value] of Object.entries(OLD))
      await Bun.write(`${root}/${path}`, JSON.stringify(value));
    await Bun.write(
      `${root}/workspaces/home/actions/lint.script.md`,
      "---\nlabel: Lint\nkind: command\n---\ntrue\n",
    );
    const own = `${root}/workspaces/home`;
    await Bun.write(`${own}/steps/plan.step.md`, "---\nlabel: Our plan\nkind: agent\n---\nPlan.\n");
    await Bun.write(
      `${own}/deep.harness.md`,
      "---\nlabel: Deep # ours\nbasedOnHarnessProfile: builtin:claude\n---\n",
    );
    await Bun.write(
      `${own}/ours.workflow.yaml`,
      "label: Ours\nstart: a\nsteps:\n  - { id: a, step: builtin:plan } # first\n  - { id: b, step: builtin:new }\n",
    );
    await Bun.write(`${root}/changes/PHASED/workflow.yaml`, PHASED);
    await Bun.write(`${own}/late.workflow.yaml`, PHASED.replace("Implementation", "Verification"));
    await Bun.write(
      `${root}/projects/home/shop/ask.prompt.md`,
      "---\nlabel: Ask # us\nphases: [Blocked]\n---\nWell?\n",
    );
    // Another plan than Corvi's, where nothing chose that by its key.
    const away = `${root}/workspaces/away`;
    await Bun.write(`${away}/plan.step.md`, "---\nlabel: Away plan\nkind: agent\n---\nPlan.\n");
    await Bun.write(`${away}/claude.harness.md`, "---\nlabel: Claude, ours\n---\n");
    await Bun.write(
      `${root}/state/corvi/terminal-windows.json`,
      JSON.stringify({
        version: 1,
        changes: { "OLD-1": [{ id: "w1", label: "claude", harness: "builtin:claude" }] },
        closed: [],
      }),
    );
    await Bun.write(
      `${root}/${RUNS}`,
      lined(
        record("1:1", "failed", { mine: 1 }),
        "cut off {",
        record("2:1", "failed"),
        record("3:1", "stopped"),
        record("4:1", "failed"),
        record("5:1", "failed"),
      ),
    );
    await Bun.write(
      `${root}/${JOBS_AFTER}`,
      Buffer.concat([CUT, Buffer.from(lined(record("5:1:50", "stopped", WAITED)))]),
    );
    await Bun.write(
      `${root}/${JOBS}`,
      lined(
        record("1:1:10", "stopped", WAITED),
        record("1:1:11", "ok", STEPS),
        record("2:1:20", "stopped", WAITED),
        record("2:1:21", "failed", STEPS),
        record("3:1:30", "stopped", STEPS),
      ),
    );
    for (const path of ["client/app.js", "corvi-app-4100.pid", "sandboxes/shop/home/mine.txt"])
      await Bun.write(`${root}/state/corvi/${path}`, "x");
    await Bun.write(`${root}/state/corvi/unused-images.json`, JSON.stringify({ "corvi-environment:a1": 1 }));
    const shopOf = `${root}/projects/home/shop`;
    await Bun.write(`${shopOf}/PROJECT.md`, "---\ntitle: Shop\n---\n");
    const old =
      "---\ntitle: Dependencies # weekly\ncron: 0 9 * * 1\ntimezone: UTC\nmine: 1\n---\nUpdate them.\n";
    await Bun.write(`${shopOf}/deps.schedule.md`, old);
    await Bun.write(`${shopOf}/broken.schedule.md`, "nothing");
    await Bun.write(`${shopOf}/latin.schedule.md`, LATIN);
    await Bun.write(
      `${shopOf}/braces.schedule.md`,
      "---\ntitle: Braces\ncron: 0 9 * * 1\n---\nKeep {title} as it is.\n",
    );
    await Bun.write(`${root}/projects/home/old/PROJECT.md`, ARCHIVED);
    await Bun.write(`${root}/projects/home/undone/PROJECT.md`, "---\ntitle: Undone\narchived: false\n---\n");
    await Bun.write(`${root}/changes/OLD-1/notes.md`, "remember\n");
    // Of when the backlog was called feedback.
    await Bun.write(`${root}/changes/OLD-1/feedback-images/shot.png`, "picture");
    await Bun.write(`${root}/changes/OLD-1/PLAN.md`, "# Old\n\n![shot.png](feedback-images/shot.png)\n");
    await Bun.write(
      `${root}/state/corvi/events/${createdToday.slice(0, 10)}.jsonl`,
      lined({
        id: "e-1",
        at: createdToday,
        kind: "feedback.created",
        workspace: "home",
        title: "From before",
      }),
    );
    await Bun.write(
      `${own}/skills/sort/SKILL.md`,
      "---\nname: sort\ndescription: Sorts.\n---\ncorvi feedback list\n",
    );
    await Bun.write(`${own}/triage.prompt.md`, "---\nlabel: Triage\n---\nRun corvi feedback list.\n");
    const shop = await repositoryWithRemote(root, "shop");
    const bare = await repository(root, "bare");
    // Another clone of the first.
    const again = join(root, "again");
    await git(root, "clone", "--quiet", remoteOf(root, "shop"), again);
    await Bun.write(
      `${root}/projects/home/store/PROJECT.md`,
      `---\n# mine\ntitle: Store\nrepositories:\n  - ${shop}\n  - ${again}\n  - ${bare}\n  - /srv/gone\n---\n\nAbout it.\n`,
    );
    const entries = {
      // Only the project Store has it, whatever change it was written in and wherever it was cloned.
      aaaa: entryOf("20250101-120000-aaaa", { changeId: "OLD-2" }, [again]),
      // No project has both, so it goes by its change.
      bbbb: entryOf("20250101-120000-bbbb", { changeId: "OLD-2" }, [shop, "/repo"]),
      // This change is in no project that is still there.
      cccc: entryOf("20250101-120000-cccc", { changeId: "OLD-3" }),
      dddd: { ...entryOf("20250101-120000-dddd", {}, [shop]), project: "old" },
    };
    for (const [name, entry] of Object.entries(entries))
      await Bun.write(
        `${root}/workspaces-data/home/feedback/20250101-120000-${name}.json`,
        JSON.stringify(entry),
      );
    for (const [id, project] of [
      ["OLD-2", "undone"],
      ["OLD-3", "deleted"],
    ])
      await Bun.write(
        `${root}/changes/${id}/change.json`,
        JSON.stringify({ id, branch: id, workspace: "home", project, checkouts: [], createdAt }),
      );
  },
});
const { api } = corvi;

/** The schedule, which was a file of its own, then a prompt with a time in it, and names that prompt now. */
const MEMORY = "workspaces-data/home/schedules/shop/deps.json";
const FILES = [
  "projects/home/shop/deps.prompt.md",
  "config.json",
  "secrets.json",
  "changes/OLD-1/change.json",
  "changes/OLD-1/extensions/notes/notes.md",
  `workspaces-data/home/backlog/${ENTRY}.json`,
  "workspaces-data/home/backlog/20250101-120000-aaaa.json",
  "workspaces/home/scripts/lint.script.md",
  "workspaces/home/deep.harness.md",
  "workspaces/home/ours.workflow.yaml",
  "workspaces/home/new.step.md",
  "workspaces/away/claude.harness.md",
  "changes/OLD-1/subagents/r-1/session.json",
  MEMORY,
  "projects/home/store/PROJECT.md",
  "projects/home/old/PROJECT.md",
  RUNS,
  JOBS,
];

test("a server serves what an earlier one left in today's shape", async () => {
  const settings = (await api.get("/api/settings")).body.file;
  expect(settings.harnessProfileDefaults).toEqual({ user: "harness:claude" });
  expect(await corvi.json("changes", "OLD-1", "change.json")).toMatchObject({
    userHarnessProfile: "harness:claude",
    mine: "kept",
  });
  expect((await api.get("/api/ext/notes/changes/OLD-1/notes")).body).toEqual({ text: "remember\n" });
  const entry = (await api.get(`/api/backlog/${ENTRY}?workspace=home`)).body;
  expect(entry.description).toBe("Old entry");
  expect(entry.metadata.repositories[0]).toMatchObject({ path: "/repo", location: "new" });
  expect(await corvi.file("workspaces", "home", "scripts", "lint.script.md")).toBe(
    "---\nlabel: Lint\n---\ntrue\n",
  );
  expect((await corvi.json(MEMORY)).runs).toEqual([
    { at: createdAt, outcome: "started", changes: ["OLD-1"] },
    { at: createdAt, outcome: "started", window: "w3" },
  ]);
});

test("a schedule is a record that names a prompt, which the user approves once", async () => {
  const { schedules } = (await api.get("/api/projects/shop/schedules?workspace=home")).body;
  const cron = "0 9 * * 1";
  expect(schedules).toMatchObject([
    { id: "braces", cron, target: { kind: "prompt", key: "project:braces" }, approved: false },
    {
      id: "deps",
      title: "Dependencies",
      cron,
      target: { kind: "prompt", key: "project:deps" },
      approved: false,
    },
  ]);
  expect(schedules[1].runs).toHaveLength(2);
  const text = await corvi.file("projects/home/shop/deps.prompt.md");
  expect(text).toContain("label: Dependencies");
  expect(text).toContain("mine: 1");
  expect(text).not.toMatch(/title|timezone|cron/);
  // One that does not read stays, and the user is told.
  expect(await corvi.file("projects/home/shop/broken.schedule.md")).toBe("nothing");
  const latin = await Bun.file(`${corvi.root()}/projects/home/shop/latin.schedule.md`).bytes();
  expect(latin).toEqual(LATIN);
  const { events } = (await api.get("/api/event-log?kind=migration.failed")).body;
  const told = events.map((event: { title: string }) => event.title);
  expect(told).toContain("The schedule broken was left as it is, and does not run");
  expect(told).toContain("The schedule deps was for the time zone UTC");
});

test("each workspace has what Corvi ships as files of its own, and nothing names a built-in", async () => {
  const { files } = (await api.get("/api/config/index?root=workspace&workspace=home")).body;
  const paths = files.map(({ path }: { path: string }) => path);
  expect(paths).toEqual(expect.arrayContaining(["feature.workflow.yaml", "steps/plan.step.md"]));
  // The user's own plan is the only one, so that `plan` still names one step.
  expect(paths).not.toContain("plan.step.md");
  expect(await corvi.file("workspaces/home/deep.harness.md")).toBe(
    "---\nlabel: Deep # ours\nharness: claude\n---\n",
  );
  expect(await corvi.file("workspaces/away/claude.harness.md")).toBe(
    "---\nlabel: Claude, ours\nharness: claude\n---\n",
  );
  const ours = await corvi.file("workspaces/home/ours.workflow.yaml");
  expect(ours).toContain("{ id: a, step: workspace:plan } # first");
  expect(ours).toContain("step: workspace:new");
  // The empty step is no file of Corvi's any more, so a template that points at it gets one.
  expect(await corvi.file("workspaces/home/new.step.md")).toContain("label: New");
  const template = files.find(({ path }: { path: string }) => path === "ours.workflow.yaml");
  expect(template.problems ?? []).toEqual([]);
  expect(await corvi.file("state/corvi/terminal-windows.json")).not.toContain("builtin:");
  const [home] = (await corvi.json("config.json")).workspaces;
  expect(home.settings).toEqual({
    defaultWorkflow: "workspace:feature",
    harnessProfileDefaults: { subagents: "workspace:pi-bare" },
    notifications: { "backlog.created": "toast" },
  });
  expect(await corvi.json("changes/OLD-1/subagents/r-1/session.json")).toMatchObject({
    profile: "workspace:reviewer",
    harnessProfileKey: "harness:pi",
  });
  expect((await corvi.json(`workspaces-data/home/backlog/${ENTRY}.json`)).pickup).toEqual({
    workflow: "workspace:feature",
  });
});

test("the secrets of the config file are in a file of their own, and in no copy of the old one", async () => {
  expect(await corvi.json("secrets.json")).toEqual({
    extensionSettings: { jira: { token: "jira-s3cret" } },
    workspaces: { far: { remote: { ...FAR, token: "far-s3cret" } } },
  });
  for (const name of ["config.json", "config.json.bak"])
    expect(await corvi.file(name)).not.toContain("s3cret");
  const { file } = (await api.get("/api/settings")).body;
  expect(file.extensionSettings.jira).toEqual({ project: "OLD", token: "********" });
  expect(file.workspaces[2].remote).toEqual({ ...FAR, token: "********" });
});

test("what could not be converted is told, once", async () => {
  const told = async (): Promise<{ title: string }[]> =>
    (await api.get("/api/event-log?kind=migration.failed")).body.events;
  await until(async () => (await told()).length, 14);
  expect((await told()).map(({ title }) => title).sort()).toEqual([
    '2 files of yours say "feedback", which Corvi calls the backlog now',
    "A project's repository is still a folder",
    "A project's repository is still a folder",
    "A workflow no longer moves the ticket of its change",
    "An open entry of the backlog is in no project",
    "Homes of sandboxes or containers of an older Corvi were deleted",
    "Images of when Corvi ran work in containers can still be on this computer",
    'The harness profile "claude" of Away runs only where it is chosen',
    "The schedule braces has words in braces, which are filled in now",
    "The schedule broken was left as it is, and does not run",
    "The schedule deps was for the time zone UTC",
    "The schedule latin was left as it is, and does not run",
    'The script "Tests" was waiting for a slot and was not run',
    "steps/plan.step.md of Home is used now where Corvi's own was chosen",
  ]);
});

test("a project names its repositories by their address, and one without any stays and is told", async () => {
  const bare = `${corvi.root()}/repositories/bare`;
  const url = `file://${remoteOf(corvi.root(), "shop")}`;
  const text = await corvi.file("projects/home/store/PROJECT.md");
  expect(text).toContain("# mine\ntitle: Store\n");
  expect(text).toEndWith("\nAbout it.\n");
  expect((Bun.YAML.parse(text.split("---")[1] ?? "") as { repositories: string[] }).repositories).toEqual([
    url,
    bare,
    "/srv/gone",
  ]);
  const { events } = (await api.get("/api/event-log?kind=migration.failed")).body;
  const told = events.map(({ detail }: { detail?: string }) => detail ?? "").join("\n");
  expect(told).toContain(`${bare} has no remote named origin`);
  expect(told).toContain("/srv/gone is not a repository");
});

test("a backlog entry is for the project that picked it up, or for that of its change", async () => {
  const projectOf = async (name: string): Promise<unknown> =>
    (await corvi.json(`workspaces-data/home/backlog/20250101-120000-${name}.json`)).project;
  expect(await Promise.all(["aaaa", "bbbb", "cccc", "dddd", "abcd"].map(projectOf))).toEqual([
    "store",
    "undone",
    undefined,
    "old",
    undefined,
  ]);
  // When it was last edited stays what it was.
  const moved = await corvi.json("workspaces-data/home/backlog/20250101-120000-aaaa.json");
  expect(moved.updatedAt).toBe(createdAt);
});

test("what was called feedback is the backlog, with its pictures, its events and how those are told", async () => {
  expect(await corvi.file("changes/OLD-1/backlog-images/shot.png")).toBe("picture");
  expect(await corvi.file("changes/OLD-1/PLAN.md")).toContain("](backlog-images/shot.png)");
  const { events } = (await api.get("/api/event-log?kind=backlog.created")).body;
  expect(events).toMatchObject([{ id: "e-1", title: "From before" }]);
  const { file } = (await api.get("/api/settings")).body;
  expect(file.workspaces[0].settings.notifications).toEqual({ "backlog.created": "toast" });
  // What the user wrote is told, and stays.
  expect(await corvi.file("workspaces/home/triage.prompt.md")).toContain("corvi feedback list");
  expect(await Bun.file(`${corvi.root()}/workspaces-data/home/feedback`).exists()).toBe(false);
});

test("an archived project is closed in its workspace, and its file stays as it was", async () => {
  const config = await corvi.json("config.json");
  expect(config.workspaces.map((one: { closedProjects?: string[] }) => one.closedProjects)).toEqual([
    ["old"],
    undefined,
    undefined,
  ]);
  expect(await corvi.file("projects/home/old/PROJECT.md")).toBe(ARCHIVED);
  const { projects } = (await api.get("/api/projects?workspace=home")).body;
  expect(projects.filter((one: { archived: boolean }) => one.archived)).toMatchObject([{ id: "old" }]);
});

test("a job of the CI that got no runner is told from one that was stopped, and its run from one that failed", async () => {
  const read = async (path: string): Promise<unknown[]> =>
    (await corvi.file(path))
      .trim()
      .split("\n")
      .map((line) => (line.startsWith("{") ? JSON.parse(line) : line));
  // One with a job that did fail stays failed, and so does one whose jobs nobody knows.
  expect(await read(RUNS)).toEqual([
    record("1:1", "not-started", { mine: 1 }),
    "cut off {",
    record("2:1", "failed"),
    record("3:1", "stopped"),
    record("4:1", "failed"),
    record("5:1", "not-started"),
  ]);
  const after = Buffer.from(await Bun.file(join(corvi.root(), JOBS_AFTER)).arrayBuffer());
  expect(after.subarray(0, CUT.length)).toEqual(Buffer.from(CUT));
  expect(JSON.parse(after.subarray(CUT.length).toString())).toEqual(
    record("5:1:50", "not-started", { queued: 901, steps: [] }),
  );
  expect(await read(JOBS)).toEqual([
    record("1:1:10", "not-started", { queued: 901, steps: [] }),
    record("1:1:11", "ok", STEPS),
    record("2:1:20", "not-started", { queued: 901, steps: [] }),
    record("2:1:21", "failed", STEPS),
    record("3:1:30", "stopped", STEPS),
  ]);
});

test("what only an older version used is gone, and the user is told of the homes and the images", async () => {
  const names = await readdir(join(corvi.root(), "state", "corvi"));
  for (const old of ["client", "corvi-app-4100.pid", "sandboxes", "unused-images.json"])
    expect(names).not.toContain(old);
  const { events } = (await api.get("/api/event-log?kind=migration.failed")).body;
  const told = events.map(({ detail }: { detail?: string }) => detail ?? "").join("\n");
  expect(told).toContain("podman rmi corvi-environment:a1");
  expect(told).toContain(`${join(corvi.root(), "state", "corvi", "sandboxes")} is gone. It had shop.`);
});

test("a change has no phase any more, and the work begins at the step that named that phase", async () => {
  const record = await corvi.json("changes", "PHASED", "change.json");
  expect(record).toMatchObject({ startedAt: createdAt });
  expect(record).not.toHaveProperty("state");
  const gone = await corvi.json("changes-archive", "GONE", "change.json");
  expect(gone).toMatchObject({ state: "Cancelled" });
  expect(gone).not.toHaveProperty("cancelledFrom");
  // A step keeps the colour of its phase. Its work began, so there is no ticket to move any more.
  const colored = (color: string): string =>
    PHASED.replace("phase: Ideation", "color: teal").replace("phase: Implementation", `color: ${color}`);
  expect(await corvi.file("changes/PHASED/workflow.yaml")).toBe(colored("blue"));
  expect(await corvi.file("workspaces/home/late.workflow.yaml")).toBe(colored("purple"));
  expect(await corvi.file("projects/home/shop/ask.prompt.md")).toBe(
    "---\nlabel: Ask # us\nusableIn:\n  - change\n---\nWell?\n",
  );
  const { events } = (await api.get("/api/event-log?kind=migration.failed&limit=100")).body;
  const told = events.filter(({ detail }: { detail: string }) => detail.includes("start-ticket"));
  expect(told.map(({ title }: { title: string }) => title)).toEqual([
    "A workflow no longer moves the ticket of its change",
  ]);
  expect(told[0].detail).toContain("late.workflow.yaml");
});

test("each conversion is written down, so that a second start changes nothing", async () => {
  const config = await corvi.json("config.json");
  expect(config.ownKey).toEqual({ kept: true });
  expect(JSON.stringify(config)).not.toContain("orchestratorHarnessProfile");
  // A Corvi that knows more or fewer of them finds these by name: they are not renamed.
  expect(config.migrations).toEqual([
    "2026-12-18-scripts-and-prompts",
    "2026-12-22-change-harness-profiles",
    "2026-12-22-feedback-repositories",
    "2026-12-22-harness-profile-defaults",
    "2026-12-22-notes-into-extension",
    "2026-12-25-without-workers",
    "2026-12-29-builtins-into-workspaces",
    "2026-12-29-secrets-apart",
    "2026-12-29-without-standing-agent",
    "2026-12-29-project-repositories",
    "2026-12-29-schedules-into-prompts",
    "2026-12-30-closed-projects",
    "2026-12-31-schedules-apart",
    "2026-12-31-runs-not-started",
    "2027-01-01-state-of-older-versions",
    "2027-01-01-feedback-projects",
    "2027-01-01-without-phases",
    "2027-01-02-backlog",
  ]);
  const read = (): Promise<string[]> => Promise.all(FILES.map((path) => corvi.file(path)));
  // The first look at the schedules can still be to come. It turns off what nobody approved, once.
  await until(async () => (await corvi.json(MEMORY)).timing, "off");
  const converted = await read();
  await corvi.restart();
  expect(await read()).toEqual(converted);
  const { events } = (await api.get("/api/event-log?limit=100")).body;
  const kinds = events.map(({ kind }: { kind: string }) => kind);
  expect(kinds.filter((kind: string) => kind === "migration.failed")).toHaveLength(14);
});

test("notes are the change's own file", async () => {
  expect((await api.put("/api/ext/notes/changes/OLD-1/notes", { text: "and this\n" })).status).toBe(200);
  expect(await corvi.file("changes", "OLD-1", "extensions", "notes", "notes.md")).toBe("and this\n");
});
