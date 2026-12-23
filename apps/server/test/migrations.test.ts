/** The migrations: how the list runs and is recorded, and what each converts, over folders of the
 * test's own. The `actions/` split has its own file (`migrationScriptsAndPrompts.test.ts`). */
import { afterAll, beforeEach, expect, test } from "bun:test";
import { existsSync, readdirSync, statSync } from "node:fs";
import { chmod, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import type { ConfigFile } from "@corvi/configuration/config";
import { MIGRATIONS } from "../src/migrations/list.ts";
import type { Migration, Places } from "../src/migrations/migration.ts";
import { runMigrations, type MigrationReport } from "../src/migrations/run.ts";
import { changeHarnessProfiles } from "../src/migrations/2026-12-22-change-harness-profiles.ts";
import { feedbackRepositories } from "../src/migrations/2026-12-22-feedback-repositories.ts";
import { harnessProfileDefaults } from "../src/migrations/2026-12-22-harness-profile-defaults.ts";
import { notesIntoExtension } from "../src/migrations/2026-12-22-notes-into-extension.ts";
import { poolsOfMachines } from "../src/migrations/2026-12-22-pools-of-machines.ts";
import {
  captureErrors,
  poll,
  rememberEnv,
  runEffect,
  startTestServer,
  stopTestServer,
  testTempDir,
} from "./helpers.ts";

const restoreEnv = rememberEnv("CORVI_CONFIG");
const temporary: string[] = [];

let dir: string;
let places: Places;
beforeEach(async () => {
  dir = await testTempDir("migrations");
  temporary.push(dir);
  process.env.CORVI_CONFIG = join(dir, "config.json");
  places = {
    configDir: dir,
    changeRoots: [{ root: join(dir, "changes"), archiveRoot: join(dir, "changes-archive") }],
    workspacesDataDir: join(dir, "workspaces-data"),
  };
});
afterAll(async () => {
  restoreEnv();
  for (const one of temporary) await rm(one, { recursive: true, force: true });
});

const put = async (path: string, content: unknown): Promise<string> => {
  const at = join(dir, path);
  await mkdir(dirname(at), { recursive: true });
  await writeFile(at, typeof content === "string" ? content : `${JSON.stringify(content, null, 2)}\n`);
  return at;
};
const text = (path: string): Promise<string> => readFile(join(dir, path), "utf8");
const json = async (path: string): Promise<unknown> => JSON.parse(await text(path));

/** For a migration that has nothing to report. */
const unreported = (title: string): never => {
  throw new Error(`reported: ${title}`);
};

/** A migration that notes it ran, and fails while `broken` says so. */
const fake = (id: string, ran: string[], broken: () => boolean = () => false): Migration => ({
  id,
  run: (config) => {
    ran.push(id);
    if (broken()) throw new Error(`${id} broke`);
    return { ...config, planTemplate: `${config.planTemplate ?? ""}${id} ` };
  },
});
const run = (migrations: readonly Migration[]): Promise<readonly MigrationReport[]> =>
  runEffect(runMigrations(migrations, () => places));

test("the list is in the order of its ids, each once, and each in the file of its name", () => {
  const ids = MIGRATIONS.map(({ id }) => id);
  expect(ids).toEqual([...new Set(ids)].sort());
  const files = readdirSync(join(import.meta.dirname, "../src/migrations")).filter((name) =>
    /^\d/.test(name),
  );
  expect(files.sort()).toEqual(ids.map((id) => `${id}.ts`));
});

test("pending migrations run once, in order, and the backup is the config from before them all", async () => {
  await put("config.json", { somethingNewer: 1, migrations: ["gone", "b"] });
  const before = await text("config.json");
  const ran: string[] = [];
  const list = [fake("a", ran), fake("b", ran), fake("c", ran)];
  await run(list);
  expect(ran).toEqual(["a", "c"]);
  const after = { somethingNewer: 1, planTemplate: "a c ", migrations: ["gone", "b", "a", "c"] };
  expect(await json("config.json")).toEqual(after);
  expect(await text("config.json.bak")).toBe(before);

  const { mtimeMs } = statSync(join(dir, "config.json"));
  await run(list);
  expect(ran).toEqual(["a", "c"]);
  expect(statSync(join(dir, "config.json")).mtimeMs).toBe(mtimeMs);
});

test("a machine without a config file gets one with the record", async () => {
  await run([fake("a", [])]);
  expect(await json("config.json")).toEqual({ planTemplate: "a ", migrations: ["a"] });
});

test("a failure stops the ones after it, keeps the ones before, and is tried again", async () => {
  const ran: string[] = [];
  let broken = true;
  const list = [fake("a", ran), fake("b", ran, () => broken), fake("c", ran)];
  using errors = captureErrors();
  expect(await run(list)).toEqual([
    {
      title: "The migration b failed and is tried again at the next start",
      detail: "b broke",
    },
  ]);
  expect(ran).toEqual(["a", "b"]);
  expect(await json("config.json")).toEqual({ planTemplate: "a ", migrations: ["a"] });
  expect(errors.lines.join("\n")).toContain("The migration b failed");

  broken = false;
  expect(await run(list)).toEqual([]);
  expect(ran).toEqual(["a", "b", "b", "c"]);
  expect(await json("config.json")).toEqual({ planTemplate: "a b c ", migrations: ["a", "b", "c"] });
});

test("a config file that does not read is left alone, and a mangled record costs nothing else", async () => {
  using errors = captureErrors();
  await put("config.json", "{ not json");
  const ran: string[] = [];
  expect(await run([fake("a", ran)])).toEqual([]);
  expect(ran).toEqual([]);
  expect(await text("config.json")).toBe("{ not json");
  expect(errors.lines.join("\n")).toContain("no migration was run");

  await put("config.json", { planTemplate: "mine ", migrations: "a" });
  await run([fake("a", ran)]);
  expect(await json("config.json")).toEqual({ planTemplate: "mine a ", migrations: ["a"] });
});

test.skipIf(process.getuid?.() === 0)(
  "a config file that cannot be written is a failure with its own reason",
  async () => {
    await put("config.json", {});
    await chmod(dir, 0o500);
    using errors = captureErrors();
    try {
      expect(await run([fake("a", [])])).toEqual([
        {
          title: "The migrations could not be recorded and are tried again at the next start",
          detail: expect.stringContaining("EACCES"),
        },
      ]);
    } finally {
      await chmod(dir, 0o700);
    }
    expect(errors.lines.join("\n")).toContain("could not be recorded");
    expect(await json("config.json")).toEqual({});
  },
);

test("the settings' harnessDefaults become harnessProfileDefaults, unless those are there", () => {
  const convert = (config: object): ConfigFile =>
    harnessProfileDefaults.run(config as ConfigFile, places, unreported);
  expect(convert({ planTemplate: "# ", harnessDefaults: { user: "workspace:harnesses/mine" } })).toEqual({
    planTemplate: "# ",
    harnessProfileDefaults: { user: "workspace:harnesses/mine" },
  });
  expect(convert({ harnessDefaults: { user: "old" }, harnessProfileDefaults: { user: "new" } })).toEqual({
    harnessProfileDefaults: { user: "new" },
  });
  // A value the setting cannot hold would make the whole file unreadable.
  expect(convert({ harnessDefaults: { user: 5, subagents: "builtin:pi" } })).toEqual({
    harnessProfileDefaults: { subagents: "builtin:pi" },
  });
});

test("a change's harness keys get their new names, active or archived, and nothing else moves", async () => {
  const old = { id: "one", revision: 4, custom: true, userHarness: "builtin:pi", subagentHarness: "x" };
  await put("changes/one/change.json", old);
  await chmod(join(dir, "changes/one/change.json"), 0o600);
  await put("changes-archive/two/change.json", { id: "two", userHarness: "old", userHarnessProfile: "new" });
  const untouched = {
    "changes/current/change.json": '{"id":"current","userHarnessProfile":"p"}',
    "changes/newer/change.json": '{"id":"newer","formatVersion":4,"userHarness":"theirs"}',
    "changes/broken/change.json": "{ not json",
  };
  for (const [path, content] of Object.entries(untouched)) await put(path, content);
  await put("changes/leftover/file.txt", "not a change");

  using errors = captureErrors();
  changeHarnessProfiles.run({}, places, unreported);
  expect(await json("changes/one/change.json")).toEqual({
    id: "one",
    revision: 4,
    custom: true,
    userHarnessProfile: "builtin:pi",
    subagentHarnessProfile: "x",
  });
  expect(statSync(join(dir, "changes/one/change.json")).mode & 0o777).toBe(0o600);
  expect(await json("changes-archive/two/change.json")).toEqual({ id: "two", userHarnessProfile: "new" });
  for (const [path, content] of Object.entries(untouched)) expect(await text(path), path).toBe(content);
  expect(errors.lines).toHaveLength(1);
  expect(errors.lines[0]).toContain("changes/broken/change.json was left as it is");
});

// Root reads every folder, so there is nothing to see as root.
test.skipIf(process.getuid?.() === 0)(
  "a change that cannot be read fails the migration rather than being passed over",
  async () => {
    await put("changes/locked/change.json", { id: "locked", userHarness: "builtin:pi" });
    const locked = join(dir, "changes/locked");
    await chmod(locked, 0o000);
    try {
      expect(() => changeHarnessProfiles.run({}, places, unreported)).toThrow("EACCES");
    } finally {
      await chmod(locked, 0o700);
    }
  },
);

test("a change's root-level notes move under the extension, never over newer ones", async () => {
  for (const change of ["changes/one", "changes/both", "changes/linked", "changes-archive/done"])
    await put(`${change}/change.json`, { id: change });
  await put("changes/one/notes.md", "ask\n");
  await put("changes-archive/done/notes.md", "asked\n");
  await put("changes/both/notes.md", "old\n");
  await put("changes/both/extensions/notes/notes.md", "new\n");
  await symlink(await put("elsewhere.md", "linked\n"), join(dir, "changes/linked/notes.md"));

  // A file, or a link leading elsewhere, where the extension's folder would be.
  await put("changes/blocked/change.json", { id: "blocked" });
  await put("changes/blocked/notes.md", "blocked\n");
  await put("changes/blocked/extensions", "a file");
  await put("changes/away/change.json", { id: "away" });
  await put("changes/away/notes.md", "away\n");
  await mkdir(join(dir, "changes/away/extensions"));
  await mkdir(join(dir, "outside"));
  await symlink(join(dir, "outside"), join(dir, "changes/away/extensions/notes"));

  using errors = captureErrors();
  notesIntoExtension.run({}, places, unreported);
  notesIntoExtension.run({}, places, unreported);
  expect(await text("changes/blocked/notes.md")).toBe("blocked\n");
  expect(await text("changes/away/notes.md")).toBe("away\n");
  expect(readdirSync(join(dir, "outside"))).toEqual([]);
  expect(await text("changes/one/extensions/notes/notes.md")).toBe("ask\n");
  expect(existsSync(join(dir, "changes/one/notes.md"))).toBe(false);
  expect(await text("changes-archive/done/extensions/notes/notes.md")).toBe("asked\n");
  expect(await text("changes/both/notes.md")).toBe("old\n");
  expect(await text("changes/both/extensions/notes/notes.md")).toBe("new\n");
  expect(await text("changes/linked/notes.md")).toBe("linked\n");
  expect(errors.lines.filter((line) => line.includes("was left where it is"))).toHaveLength(8);
});

test("a feedback entry's plain paths become new clones, and its other fields stay", async () => {
  const entry = { id: "20250101-120000-abcd", updatedAt: "2025-01-01T12:00:00.000Z" };
  const spec = { path: "/kept", location: "original", branch: { kind: "current" } };
  const file = "workspaces-data/home/feedback/20250101-120000-abcd.json";
  await put(file, { ...entry, metadata: { workspace: "home", repositories: [" /repo ", " ", spec] } });
  const current = "workspaces-data/home/feedback/20250101-120001-abcd.json";
  await put(current, '{"metadata":{"repositories":[]}}');
  await put("workspaces-data/home/feedback/other.json", '{"metadata":{"repositories":["/x"]}}');

  // A file where a workspace's entries would be is no reason to fail.
  await put("workspaces-data/stray/feedback", "not a folder");

  feedbackRepositories.run({}, places, unreported);
  expect(await json(file)).toEqual({
    ...entry,
    metadata: {
      workspace: "home",
      repositories: [{ path: "/repo", location: "new", kind: "clone", branch: { kind: "change" } }, spec],
    },
  });
  expect(await text(current)).toBe('{"metadata":{"repositories":[]}}');
  expect(await text("workspaces-data/home/feedback/other.json")).toContain('["/x"]');
});

test.skipIf(process.getuid?.() === 0)(
  "a server whose migration fails starts, and its event log says so",
  async () => {
    await put("config.json", {});
    const locked = dirname(await put("changes/locked/change.json", { id: "locked" }));
    await chmod(locked, 0o000);
    let started: Awaited<ReturnType<typeof startTestServer>> | undefined;
    try {
      started = await startTestServer(dir);
      const log = new URL("/api/event-log?kind=migration.failed&kind=server.started", started.url);
      const events = await poll(
        async () => ((await (await fetch(log)).json()) as { readonly events: readonly unknown[] }).events,
        (found) => found.length > 1,
      );
      expect(events).toMatchObject([
        {
          title:
            "The migration 2026-12-22-change-harness-profiles failed and is tried again at the next start",
          detail: expect.stringContaining("EACCES"),
        },
        // Newest first: the start is recorded before what went wrong in it.
        { kind: "server.started" },
      ]);
      expect(await json("config.json")).toMatchObject({ migrations: ["2026-12-18-scripts-and-prompts"] });
    } finally {
      await chmod(locked, 0o700);
      await stopTestServer(started?.server, dir);
    }
  },
  120_000,
);

test("a server that starts on what an earlier Corvi left serves it converted, and a second start changes nothing", async () => {
  await put("config.json", {
    harnessDefaults: { user: "builtin:claude" },
    workspaces: [{ id: "home", name: "Home" }],
  });
  await put("workspaces/home/actions/lint.script.md", "---\nlabel: Lint\nkind: command\n---\ntrue\n");
  const createdAt = "2025-01-01T12:00:00.000Z";
  await put("changes/OLD-1/change.json", {
    id: "OLD-1",
    branch: "OLD-1",
    workspace: "home",
    checkouts: [],
    createdAt,
    userHarness: "builtin:claude",
  });
  await put("changes/OLD-1/notes.md", "remember\n");
  const id = "20250101-120000-abcd";
  await put(`workspaces-data/home/feedback/${id}.json`, {
    id,
    kind: "idea",
    status: "open",
    source: "user",
    description: "Old entry",
    tags: [],
    images: [],
    metadata: { workspace: "home", repositories: ["/repo"] },
    createdAt,
    updatedAt: createdAt,
  });
  const files = [
    "config.json",
    "changes/OLD-1/change.json",
    "changes/OLD-1/extensions/notes/notes.md",
    `workspaces-data/home/feedback/${id}.json`,
    "workspaces/home/scripts/lint.script.md",
  ];

  let started: Awaited<ReturnType<typeof startTestServer>> | undefined;
  try {
    started = await startTestServer(dir);
    const { url } = started;
    const get = async (path: string): Promise<unknown> => (await fetch(new URL(path, url))).json();
    expect(await get("/api/settings")).toMatchObject({
      file: {
        harnessProfileDefaults: { user: "builtin:claude" },
        migrations: MIGRATIONS.map((one) => one.id),
      },
    });
    expect(await get("/api/ext/notes/changes/OLD-1/notes")).toEqual({ text: "remember\n" });
    expect(await json("changes/OLD-1/change.json")).toMatchObject({ userHarnessProfile: "builtin:claude" });
    expect(JSON.stringify(await get("/api/feedback?workspace=home"))).toContain("Old entry");
    expect(await text("workspaces/home/scripts/lint.script.md")).toBe("---\nlabel: Lint\n---\ntrue\n");
    const converted = await Promise.all(files.map(text));
    await stopTestServer(started.server, dir);

    started = await startTestServer(dir);
    expect(await Promise.all(files.map(text))).toEqual(converted);
  } finally {
    await stopTestServer(started?.server, dir);
  }
}, 120_000);

/** The pools migration over a config, what it reported, and the same again over its own answer. */
const poolsOf = (config: unknown): { readonly config: ConfigFile; readonly said: readonly string[] } => {
  const said: string[] = [];
  const report = (title: string): void => void said.push(title);
  const once = poolsOfMachines.run(config as ConfigFile, places, report);
  expect(poolsOfMachines.run(once, places, () => undefined)).toEqual(once);
  return { config: once, said };
};
const mac = { id: "w-mac", name: "mac", role: "worker" };

test("a config without pools or a worker stays as it is", () => {
  const config = { planTemplate: "mine", workspaces: [{ id: "a", settings: { baseBranch: "main" } }] };
  expect(poolsOf(config)).toEqual({ config: config as unknown as ConfigFile, said: [] });
});

test("a workspace's pools become their machines', and the workspace may use those", () => {
  const { config, said } = poolsOf({
    devices: [mac],
    workspaces: [
      {
        id: "a",
        settings: {
          pools: [
            { name: "here", active: 2, total: 4 },
            { name: "heavy", target: { worker: "mac" }, active: 1 },
          ],
        },
      },
      { id: "b" },
    ],
  });
  expect(said).toEqual([]);
  expect(config).toEqual({
    devices: [mac],
    machines: {
      local: { pools: [{ name: "here", active: 2, total: 4 }] },
      "w-mac": { pools: [{ name: "heavy", active: 1 }] },
    },
    workspaces: [{ id: "a", settings: { runsOn: ["local", "w-mac"] } }, { id: "b" }],
  } as unknown as ConfigFile);
});

test("one name twice on a machine keeps the higher limits, and none is the highest", () => {
  const of = (active?: number, total?: number): unknown => ({
    settings: { pools: [{ name: "p", active, total }] },
  });
  expect(poolsOf({ workspaces: [of(1, 8), of(3, 4)] }).config.machines).toEqual({
    local: { pools: [{ name: "p", active: 3, total: 8 }] },
  });
  expect(poolsOf({ workspaces: [of(1, 8), of(3)] }).config.machines).toEqual({
    local: { pools: [{ name: "p", active: 3 }] },
  });
});

test("a second pool of a machine is named by the workspace that had it", () => {
  const { config } = poolsOf({
    workspaces: [
      { id: "a", settings: { pools: [{ name: "one" }] } },
      { id: "b", settings: { pools: [{ name: "two" }] } },
    ],
  });
  expect(config.workspaces).toEqual([
    { id: "a", settings: {} },
    { id: "b", settings: { runsOn: ["local/two"] } },
  ] as never);
});

test("a runner's worker goes first in runsOn, and the rest of the runner stays", () => {
  const { config } = poolsOf({
    devices: [mac],
    runner: { worker: "w-mac", backend: "container" },
    workspaces: [{ id: "a", settings: { runner: { worker: "gone" } } }, { id: "b" }],
  });
  expect(config).toMatchObject({
    runner: { backend: "container" },
    runsOn: ["w-mac", "local"],
    workspaces: [{ id: "a", settings: { runsOn: ["gone", "local"] } }, { id: "b" }],
  });
  expect(config.workspaces?.[0]?.settings).not.toHaveProperty("runner");
});

test("a name means the machine that is paired now, not one that was removed", () => {
  const { config } = poolsOf({
    devices: [{ ...mac, id: "w-old", revokedAt: "2026-12-01T00:00:00Z" }, mac],
    pools: [{ name: "heavy", target: { worker: "mac" }, active: 1 }],
    runner: { worker: "mac" },
  });
  expect(config).toMatchObject({
    machines: { "w-mac": { pools: [{ name: "heavy", active: 1 }] } },
    runsOn: ["w-mac", "local"],
  });
});

test("a change, its waiting runs and its subagents name a pool, and their workspace gets the machine", async () => {
  await put("changes/one/change.json", {
    id: "one",
    workspace: "b",
    runner: { worker: "mac", container: "node" },
  });
  await put("changes/one/queued-runs.json", {
    version: 1,
    runs: [{ id: "q", runner: { worker: "mac" } }, { id: "r" }],
  });
  await put("changes/one/subagents/s1/session.json", { id: "s1", runner: { worker: "mac" } });
  const { config, said } = poolsOf({ devices: [mac], workspaces: [{ id: "a" }, { id: "b" }] });
  expect(said).toEqual([]);
  expect(await json("changes/one/change.json")).toEqual({
    id: "one",
    workspace: "b",
    runner: { pool: "w-mac", container: "node" },
  });
  expect(await json("changes/one/queued-runs.json")).toEqual({
    version: 1,
    runs: [{ id: "q", runner: { pool: "w-mac" } }, { id: "r" }],
  });
  expect(await json("changes/one/subagents/s1/session.json")).toEqual({
    id: "s1",
    runner: { pool: "w-mac" },
  });
  expect(config.workspaces).toEqual([
    { id: "a" },
    { id: "b", settings: { runsOn: ["local", "w-mac"] } },
  ] as never);
});

test("what has no equal stays in the file and is reported", async () => {
  const change = { id: "one", runner: { selector: { os: "linux" } } };
  await put("changes/one/change.json", change);
  const settings = {
    pools: [
      { name: "gpu", target: { selector: { gpu: "yes" } }, active: 1 },
      { name: "boxes", target: { backend: "container" } },
      { name: "node", target: { container: "node" } },
    ],
    runner: { selector: { os: "darwin" } },
  };
  const { config, said } = poolsOf({ workspaces: [{ id: "a", name: "Mine", settings }] });
  expect(config).toEqual({ workspaces: [{ id: "a", name: "Mine", settings }] } as never);
  expect(await json("changes/one/change.json")).toEqual(change);
  expect(said).toHaveLength(5);
  expect(said).toContain('The pool "gpu" of the workspace Mine limits nothing any more');
});
