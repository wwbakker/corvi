/** The history of a workspace's records: what is kept of changes and of the backlog, and where it is pushed. */
import { beforeAll, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { chmod, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { budget, waitFor } from "@corvi/test-support/wait";
import { put, worktree } from "../src/checkouts.ts";
import { standIn } from "../src/programs.ts";
import { git, repository } from "../src/repositories.ts";
import { suite } from "../src/suite.ts";

const corvi = suite("suite-records-history", {
  config: {
    workspaces: [
      { id: "first", name: "First" },
      { id: "main", name: "Main" },
      { id: "other", name: "Other" },
      { id: "leaving", name: "Leaving" },
    ],
  },
  // A look five times a second, and a remote that failed is tried again every second.
  env: { CORVI_PROJECTS_MS: "200" },
  // What the user has git ignore everywhere.
  before: (root) => put(join(root, "home", ".config", "git"), { ignore: "PLAN.md\n*.json\n" }),
});
const { api } = corvi;
// A backlog entry needs a project to be for.
beforeAll(async () => {
  for (const workspace of ["first", "main", "other", "leaving"])
    expect((await api.post(`/api/projects?workspace=${workspace}`, { title: "Notes" })).status).toBe(201);
});

const history = (workspace = "main"): string => join(corvi.root(), "workspaces-data", workspace, "history");
const until = (what: string, accept: () => Promise<boolean>): Promise<void> =>
  waitFor(what, accept, budget(20_000));
/** A file as the last commit has it; nothing when that has no such file. */
const committed = (path: string, folder = history()): Promise<string | undefined> =>
  git(folder, "show", `HEAD:${path}`).catch(() => undefined);
const untilCommitted = (path: string, text: string, folder?: string): Promise<void> =>
  until(`${path} with ${text}`, async () => (await committed(path, folder))?.includes(text) === true);
const head = (folder: string): Promise<string> => git(folder, "rev-parse", "HEAD");
/** An empty repository for the backup. */
const bare = async (name: string): Promise<string> => {
  const path = join(corvi.root(), "remotes", `${name}.git`);
  await git(corvi.root(), "init", "--quiet", "--bare", path);
  return path;
};
/** A change of a workspace, or of none, with a plan. */
const planned = async (id: string, workspace: string | undefined, plan: string): Promise<string> => {
  const checkouts = [worktree(await repository(corvi.root(), `of-${id}`))];
  const made = await api.post("/api/changes", { id, checkouts, ...(workspace && { workspace }) });
  expect(made.status).toBe(201);
  await writeFile(join(made.body.changeDir, "PLAN.md"), `${plan}\n`);
  return made.body.changeDir;
};
const backUpTo = async (address: string, workspace = "main"): Promise<void> => {
  const { file } = (await api.get("/api/settings")).body;
  const workspaces = file.workspaces.map((one: { id: string }) =>
    one.id === workspace ? { ...one, settings: { historyRemote: address } } : one,
  );
  expect((await api.put("/api/settings", { ...file, workspaces })).status).toBe(200);
};
const failures = async (): Promise<{ title: string; detail: string; workspace: string }[]> =>
  (await api.get("/api/event-log?kind=history.failed")).body.events;
/** Room for several looks, for something that must not happen. */
const someLooks = (): Promise<void> => Bun.sleep(1_500);

test("an overwritten plan can be read back, and only the records are kept", async () => {
  const folder = await planned("RH-1", "main", "the plan before");
  await put(folder, {
    "PLAN.md": "the first plan\n",
    "questions.json": '{"questions":[],"inbox":[]}\n',
    "workflow.yaml": "steps: []\n",
    "extensions/notes/notes.md": "a note\n",
    "transcripts/agent.jsonl": "said\n",
  });
  await untilCommitted("changes/RH-1/PLAN.md", "the first plan");
  const first = await head(history());
  await writeFile(join(folder, "PLAN.md"), "another plan\n");
  await untilCommitted("changes/RH-1/PLAN.md", "another plan");
  expect(await git(history(), "show", `${first}:changes/RH-1/PLAN.md`)).toBe("the first plan");
  const kept = (await git(history(), "ls-tree", "-r", "--name-only", "HEAD", "changes/RH-1")).split("\n");
  expect(kept.sort()).toEqual(
    ["PLAN.md", "change.json", "extensions/notes/notes.md", "questions.json", "workflow.yaml"].map(
      (name) => `changes/RH-1/${name}`,
    ),
  );
}, 45_000);

test("without a difference there is no commit", async () => {
  await untilCommitted("changes/RH-1/PLAN.md", "another plan");
  const before = await head(history());
  await someLooks();
  expect(await head(history())).toBe(before);
}, 45_000);

test("a finished change stays in its place, and what is gone keeps its last version", async () => {
  const folder = await planned("RH-2", "main", "to be finished");
  const entry = (await api.post("/api/backlog?workspace=main", { project: "notes", description: "An idea" }))
    .body;
  await untilCommitted("changes/RH-2/PLAN.md", "to be finished");
  await untilCommitted(`backlog/${entry.id}.json`, "An idea");
  expect((await api.post("/api/changes/RH-2/cancel", {})).status).toBe(200);
  expect(existsSync(folder)).toBe(false);
  expect((await api.delete(`/api/backlog/${entry.id}?workspace=main`)).status).toBe(200);
  await untilCommitted("changes/RH-2/change.json", "Cancelled");
  expect(await committed("changes/RH-2/PLAN.md")).toBe("to be finished");
  expect(await committed(`backlog/${entry.id}.json`)).toContain("An idea");
}, 45_000);

test("a git that hangs in one workspace keeps no other waiting", async () => {
  const held = join(corvi.root(), "held");
  await writeFile(held, "");
  await standIn(
    corvi.root(),
    "git",
    `case "$PWD" in "${history()}") while [ -e "${held}" ]; do sleep 0.02; done ;; esac
exec "${Bun.which("git")}" "$@"`,
  );
  try {
    await api.post("/api/backlog?workspace=main", { project: "notes", description: "Held up" });
    const entry = (
      await api.post("/api/backlog?workspace=other", { project: "notes", description: "Elsewhere" })
    ).body;
    await untilCommitted(`backlog/${entry.id}.json`, "Elsewhere", history("other"));
    expect(await git(history(), "grep", "-l", "Held up", "HEAD").catch(() => "")).toBe("");
  } finally {
    await rm(held, { force: true });
    await rm(join(corvi.root(), "bin", "git"));
  }
}, 45_000);

test("the history goes where the workspace says, and catches up with what it missed", async () => {
  const remote = await bare("backup");
  const isLevel = async (): Promise<boolean> =>
    (await git(remote, "rev-parse", "--verify", "HEAD").catch(() => "")) === (await head(history()));
  const inBackup = (path: string): Promise<string> => git(remote, "show", `HEAD:${path}`).catch(() => "");
  const folder = join(corvi.root(), "changes", "RH-1");
  // Nobody said so yet.
  await someLooks();
  expect(await git(history(), "remote")).toBe("");
  await backUpTo(remote);
  await until("the first push", isLevel);

  await rename(remote, `${remote}.away`);
  await writeFile(join(folder, "PLAN.md"), "written out of reach\n");
  await untilCommitted("changes/RH-1/PLAN.md", "written out of reach");
  await until("the failure is told", async () => (await failures()).length > 0);
  await rename(`${remote}.away`, remote);
  await until("the backup has what it missed", async () =>
    (await inBackup("changes/RH-1/PLAN.md")).includes("written out of reach"),
  );
  await until("it is level", isLevel);

  await backUpTo("");
  await writeFile(join(folder, "PLAN.md"), "for here alone\n");
  await untilCommitted("changes/RH-1/PLAN.md", "for here alone");
  await someLooks();
  expect(await inBackup("changes/RH-1/PLAN.md")).toContain("written out of reach");
}, 90_000);

test("remotes that hang hold up no commit, in any workspace", async () => {
  const held = join(corvi.root(), "held-push");
  const asked = join(corvi.root(), "asked-push");
  await writeFile(held, "");
  await standIn(
    corvi.root(),
    "git",
    `case " $* " in *" push "*) : > "${asked}"; while [ -e "${held}" ]; do sleep 0.02; done ;; esac
exec "${Bun.which("git")}" "$@"`,
  );
  const plan = join(corvi.root(), "changes", "RH-1", "PLAN.md");
  try {
    // As many as there are threads for remotes.
    for (const id of ["main", "other", "first"]) {
      await rm(asked, { force: true });
      await backUpTo(await bare(`slow-${id}`), id);
      await api.post(`/api/backlog?workspace=${id}`, { project: "notes", description: "To be pushed" });
      await until(`a push of ${id}`, async () => existsSync(asked));
    }
    await writeFile(plan, "written during a push\n");
    await untilCommitted("changes/RH-1/PLAN.md", "written during a push");
    const entry = (
      await api.post("/api/backlog?workspace=leaving", { project: "notes", description: "No backup" })
    ).body;
    await untilCommitted(`backlog/${entry.id}.json`, "No backup", history("leaving"));
    expect(existsSync(held)).toBe(true);
  } finally {
    await rm(held, { force: true });
    await rm(join(corvi.root(), "bin", "git"));
    for (const id of ["main", "other", "first"]) await backUpTo("", id);
  }
}, 45_000);

test("an older version that is checked out during a look stays as it is, and what is new comes on the branch", async () => {
  const path = "changes/RH-1/PLAN.md";
  const plan = join(corvi.root(), path);
  const note = "changes/RH-1/extensions/notes/notes.md";
  const held = join(corvi.root(), "held-look");
  const asked = join(corvi.root(), "asked-look");
  await writeFile(plan, "before the look\n");
  await untilCommitted(path, "before the look");
  const branch = await git(history(), "branch", "--show-current");
  await writeFile(held, "");
  // Git says that a branch is checked out, and Corvi hears it late.
  await standIn(
    corvi.root(),
    "git",
    `"${Bun.which("git")}" "$@"
code=$?
case "$PWD $*" in "${history()} "*symbolic-ref*) : > "${asked}"; while [ -e "${held}" ]; do sleep 0.02; done ;; esac
exit $code`,
  );
  try {
    await until("a look", async () => existsSync(asked));
    // The first version has the plan, and not yet the notes.
    const first = (await git(history(), "log", "--reverse", "--format=%h", "--", path)).split("\n")[0] ?? "";
    await git(history(), "checkout", "--quiet", first);
    const older = await head(history());
    const read = await readFile(join(history(), path), "utf8");
    const hadNotes = existsSync(join(history(), note));
    await writeFile(plan, "written during the look\n");
    await rm(held);
    await someLooks();
    expect(await head(history())).toBe(older);
    expect(await readFile(join(history(), path), "utf8")).toBe(read);
    expect(existsSync(join(history(), note))).toBe(hadNotes);
    expect(await git(history(), "status", "--porcelain")).toBe("");
  } finally {
    await rm(held, { force: true });
    await rm(join(corvi.root(), "bin", "git"), { force: true });
    await git(history(), "checkout", "--quiet", branch);
  }
  await untilCommitted(path, "written during the look");
}, 60_000);

test("an edited copy is put right, and nothing is committed while an older version is checked out", async () => {
  const path = "changes/RH-1/PLAN.md";
  const plan = join(corvi.root(), path);
  await writeFile(plan, "the real plan\n");
  await untilCommitted(path, "the real plan");
  await writeFile(join(history(), path), "typed into the copy\n");
  const copy = (): Promise<string> => readFile(join(history(), path), "utf8").catch(() => "");
  await until("the copy is put right", async () => (await copy()) === "the real plan\n");
  await rm(join(history(), path));
  await until("the copy is back", async () => (await copy()) === "the real plan\n");
  await untilCommitted(path, "the real plan");

  const branch = await git(history(), "branch", "--show-current");
  await until("git is free", () =>
    git(history(), "checkout", "--quiet", "HEAD~1").then(
      () => true,
      () => false,
    ),
  );
  const older = await head(history());
  await writeFile(plan, "written meanwhile\n");
  await until("it is told", async () =>
    (await failures()).some(({ detail }) => detail.includes("an older version is checked out")),
  );
  expect(await head(history())).toBe(older);
  await git(history(), "checkout", "--quiet", branch);
  await untilCommitted(path, "written meanwhile");
}, 60_000);

test("a repository of something else is left as it is, which is told once", async () => {
  const before = (await failures()).length;
  const source = await repository(corvi.root(), "unrelated");
  const remote = join(corvi.root(), "remotes", "unrelated.git");
  await git(corvi.root(), "clone", "--quiet", "--bare", source, remote);
  const was = await git(remote, "for-each-ref");
  await backUpTo(remote, "other");
  await until("the refusal is told", async () => (await failures()).length > before);
  // More than one try.
  await Bun.sleep(2_500);
  const told = (await failures()).slice(0, -before || undefined);
  expect(told).toHaveLength(1);
  expect(told[0]).toMatchObject({
    workspace: "other",
    detail: expect.stringContaining("has commits already"),
  });
  expect(await git(remote, "for-each-ref")).toBe(was);
  await backUpTo("", "other");
}, 45_000);

test("settings are refused with an address that is none, or for all workspaces at once", async () => {
  const { file } = (await api.get("/api/settings")).body;
  const save = async (next: object): Promise<number> => (await api.put("/api/settings", next)).status;
  const main = { id: "main", name: "Main", settings: { historyRemote: "records" } };
  const before = await readFile(join(corvi.root(), "config.json"), "utf8");
  expect(await save({ ...file, workspaces: [main] })).toBe(400);
  expect(await save({ ...file, historyRemote: "git@github.com:me/records.git" })).toBe(400);
  expect(await readFile(join(corvi.root(), "config.json"), "utf8")).toBe(before);
});

test("a history that was taken away begins again with all there is", async () => {
  await mkdir(join(corvi.root(), "taken"));
  await rename(history(), join(corvi.root(), "taken", "history"));
  await untilCommitted("changes/RH-1/PLAN.md", "written meanwhile");
}, 45_000);

test("without a repository of its own nothing is pushed, whatever is around it", async () => {
  const around = join(corvi.root(), "workspaces-data");
  await mkdir(around, { recursive: true });
  await git(around, "init", "--quiet");
  await git(around, "commit", "--quiet", "--allow-empty", "-m", "of somebody else");
  await rm(history("other"), { recursive: true, force: true });
  // Git cannot make one there.
  await standIn(
    corvi.root(),
    "git",
    `case " $* " in *" init "*) exit 1 ;; esac\nexec "${Bun.which("git")}" "$@"`,
  );
  try {
    const remote = await bare("around");
    await backUpTo(remote, "other");
    await api.post("/api/backlog?workspace=other", { project: "notes", description: "Nowhere to go" });
    await until("it is told", async () => (await failures()).some(({ workspace }) => workspace === "other"));
    await someLooks();
    expect(await git(around, "remote")).toBe("");
    expect(await git(remote, "for-each-ref")).toBe("");
  } finally {
    await rm(join(corvi.root(), "bin", "git"));
    await rm(join(around, ".git"), { recursive: true });
    await backUpTo("", "other");
  }
}, 45_000);

test("a change stays in its history when its workspace is removed, and goes to no other one's", async () => {
  // One that names none is of the first workspace.
  const plans = [
    { id: "RH-3", workspace: "first", folder: await planned("RH-3", undefined, "of the first") },
    { id: "RH-4", workspace: "leaving", folder: await planned("RH-4", "leaving", "only for leaving") },
  ];
  await untilCommitted("changes/RH-3/PLAN.md", "of the first", history("first"));
  await untilCommitted("changes/RH-4/PLAN.md", "only for leaving", history("leaving"));
  const { file } = (await api.get("/api/settings")).body;
  const workspaces = file.workspaces.filter(({ id }: { id: string }) => id === "main" || id === "other");
  expect((await api.put("/api/settings", { ...file, workspaces })).status).toBe(200);
  for (const { id, workspace, folder } of plans) {
    await writeFile(join(folder, "PLAN.md"), "written after it left\n");
    await untilCommitted(`changes/${id}/PLAN.md`, "written after it left", history(workspace));
  }
  // Whose it is cannot be found out for a while.
  await chmod(history("first"), 0);
  try {
    // The rest is kept all the same.
    const entry = (
      await api.post("/api/backlog?workspace=main", { project: "notes", description: "After they left" })
    ).body;
    await untilCommitted(`backlog/${entry.id}.json`, "After they left");
    await until("it is told", async () =>
      (await failures()).some(({ detail }) => detail.includes("could not look at")),
    );
  } finally {
    await chmod(history("first"), 0o755);
  }
  await someLooks();
  for (const { id } of plans) expect([id, await committed(`changes/${id}/PLAN.md`)]).toEqual([id, undefined]);
}, 45_000);

test("a workspace with nothing in it has no history yet, so that a backup can be put there", async () => {
  const { file } = (await api.get("/api/settings")).body;
  const workspaces = [...file.workspaces, { id: "empty", name: "Empty" }];
  expect((await api.put("/api/settings", { ...file, workspaces })).status).toBe(200);
  await someLooks();
  expect(existsSync(history("empty"))).toBe(false);
}, 45_000);
