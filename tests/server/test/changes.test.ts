/** Changes: making them, editing them, their plans and their files. */
import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Answer } from "../src/api.ts";
import { git, repository, repositoryWithRemote } from "../src/repositories.ts";
import { suite } from "../src/suite.ts";

const corvi = suite("suite-changes");
const { api } = corvi;
const idea = (id: string, extra: object = {}): Promise<Answer> => api.post("/api/changes", { id, ...extra });

test("an idea needs only a name, and its record is a file in its folder", async () => {
  const made = await idea("CH-1", { title: "First", plan: "# Plan\n" });
  expect(made.status).toBe(201);
  expect(made.body.changeDir).toBe(join(corvi.root(), "changes", "CH-1"));
  expect(made.body.change).toMatchObject({ id: "CH-1", branch: "CH-1", title: "First" });
  expect(await corvi.json("changes", "CH-1", "change.json")).toMatchObject({
    id: "CH-1",
    title: "First",
    formatVersion: 3,
    checkouts: [],
  });
  expect(await corvi.file("changes", "CH-1", "PLAN.md")).toBe("# Plan\n");
  expect((await api.get("/api/changes/CH-1")).body).toMatchObject({ id: "CH-1", title: "First" });
});

test("a change without an id is named after its title", async () => {
  const made = await api.post("/api/changes", { title: "Fix the Date Parser!" });
  expect(made.body.change.id).toBe("fix-the-date-parser");
  const again = await api.post("/api/changes", { title: "Fix the date parser" });
  expect(again.status).toBe(201);
  expect(again.body.change).toMatchObject({
    id: "fix-the-date-parser-2",
    branch: "fix-the-date-parser-2",
    title: "Fix the date parser",
  });
});

test("a title can be used again after its change ended, and by several at once", async () => {
  const named = (): Promise<Answer> => api.post("/api/changes", { title: "Again" });
  expect((await named()).body.change.id).toBe("again");
  expect((await api.post("/api/changes/again/cancel", {})).status).toBe(200);
  const all = await Promise.all([1, 2, 3, 4, 5].map(named));
  expect(all.map((one) => one.body.change.id).sort()).toEqual([2, 3, 4, 5, 6].map((at) => `again-${at}`));
  expect((await api.post("/api/changes/again/reopen")).status).toBe(200);
  // An id that was typed is the user's: it is refused, and says why when the other is out of sight.
  expect((await api.post("/api/changes/again-2/cancel", {})).status).toBe(200);
  const typed = await idea("again-2");
  expect(typed.status).toBe(409);
  expect(typed.body.error).toContain("finished");
});

test("a second change for an issue gets a number behind its id and its branch, but not behind what was typed", async () => {
  const suggested = { id: "P-7", branch: "P-7-faster-search" };
  const named = async (extra: object = {}): Promise<object> =>
    (await api.post("/api/changes", { title: "Faster search", suggested, ...extra })).body.change;
  expect(await named()).toMatchObject({ id: "P-7", branch: "P-7-faster-search" });
  expect(await named()).toMatchObject({ id: "P-7-2", branch: "P-7-faster-search-2" });
  expect(await named({ branch: "mine" })).toMatchObject({ id: "P-7-3", branch: "mine" });
  // Its pull request would be found for this one too, so a branch is not shared even when the id is free.
  expect(await named({ id: "P-7-again" })).toMatchObject({ id: "P-7-again", branch: "P-7-faster-search-3" });
});

test("a record that does not read keeps its name, and a branch is not given twice at once", async () => {
  await corvi.write("changes/broken/change.json", "{ no");
  const made = await api.post("/api/changes", { title: "Broken" });
  expect(made.body.change.id).toBe("broken-2");
  const all = await Promise.all(
    [1, 2, 3, 4, 5, 6].map((at) => idea(`at-once-${at}`, { suggested: { branch: "P-8-at-once" } })),
  );
  expect(new Set(all.map((one) => one.body.change.branch)).size).toBe(6);
});

test("a branch that only the repository has counts as taken, unless the id was typed", async () => {
  const source = await repositoryWithRemote(corvi.root(), "crowded");
  await git(source, "branch", "taken");
  await git(source, "branch", "release/1");
  await git(source, "push", "--quiet", "origin", "main:theirs");
  await git(source, "fetch", "--quiet", "origin");
  const checkouts = [{ path: source, location: "new", branch: { kind: "change" } }];
  const branchOf = async (sent: object): Promise<string> => {
    const made = await api.post("/api/changes", { checkouts, ...sent });
    const { id } = made.body.change;
    return `${id} on ${await git(join(corvi.root(), "changes", id, "crowded"), "branch", "--show-current")}`;
  };
  expect(await branchOf({ title: "Taken" })).toBe("taken-2 on taken-2");
  expect(await branchOf({ title: "Theirs" })).toBe("theirs-2 on theirs-2");
  // Git has no room for a branch with the name of a folder of others.
  expect(await branchOf({ title: "Release" })).toBe("release-2 on release-2");
  // Who types its name goes on with it.
  expect(await branchOf({ id: "taken" })).toBe("taken on taken");
});

test("two changes of one title have a worktree each, on a branch each", async () => {
  const source = await repository(corvi.root(), "twins");
  const checkouts = [{ path: source, location: "new", branch: { kind: "change" } }];
  const folder = (id: string): string => join(corvi.root(), "changes", id, "twins");
  for (const id of ["twin", "twin-2"]) {
    const made = await api.post("/api/changes", { title: "Twin", checkouts });
    expect(made.body.change.id).toBe(id);
    expect(await git(folder(id), "branch", "--show-current")).toBe(id);
  }
  expect((await api.post("/api/changes/twin/cancel", { force: true })).status).toBe(200);
  expect(await git(folder("twin-2"), "branch", "--show-current")).toBe("twin-2");
  expect((await api.post("/api/changes/twin/reopen")).status).toBe(200);
  expect(await git(folder("twin"), "branch", "--show-current")).toBe("twin");
});

test("a taken id, an id that is no folder name and a project that is not there are refused", async () => {
  expect((await idea("CH-1")).status).toBe(409);
  for (const id of ["../out", "a/b", ".hidden", " "]) expect((await idea(id)).status).toBe(400);
  expect((await api.post("/api/changes", { id: "CH-X", project: "none" })).status).toBe(400);
  expect((await api.get("/api/changes/CH-X")).status).toBe(404);
  expect(existsSync(join(corvi.root(), "out"))).toBe(false);
});

test("a change with a repository gets a worktree on a branch of its own", async () => {
  const source = await repository(corvi.root(), "alpha");
  const made = await api.post("/api/changes", {
    id: "CH-2",
    checkouts: [{ path: source, location: "new", branch: { kind: "change" } }],
  });
  expect(made.status).toBe(201);
  const worktree = join(corvi.root(), "changes", "CH-2", "alpha");
  expect(await git(worktree, "branch", "--show-current")).toBe("CH-2");
  expect(await git(source, "branch", "--show-current")).toBe("main");
  const repos = (await api.get("/api/changes/CH-2/repos")).body;
  expect(repos).toHaveLength(1);
});

test("a name and nothing at all: an edit writes what it names", async () => {
  const revision = async (): Promise<number> =>
    (await corvi.json("changes", "CH-1", "change.json")).revision ?? 0;
  const before = await revision();
  expect((await api.patch("/api/changes/CH-1", {})).status).toBe(200);
  expect(await revision()).toBe(before);
  const edited = await api.patch("/api/changes/CH-1", { title: "Renamed" });
  expect(edited.body).toMatchObject({ title: "Renamed" });
  expect(edited.body).not.toHaveProperty("state");
});

test("the work on a change begins once, and not when it is over", async () => {
  await idea("CH-START");
  const start = (): Promise<Answer> => api.post("/api/changes/CH-START/start");
  const begun = await start();
  expect([begun.status, typeof begun.body.startedAt]).toEqual([200, "string"]);
  expect((await start()).body).toEqual(begun.body);
  expect((await api.post("/api/changes/CH-START/cancel", {})).status).toBe(200);
  expect((await start()).status).toBe(409);
  expect((await api.post("/api/changes/NO-CHANGE/start")).status).toBe(404);
});

test("a trial of a benchmark keeps what it is of, and gets a score while it is open", async () => {
  const trial = { benchmark: "efforts", task: "login", approach: "high" };
  const made = await idea("CH-TRIAL", { trial: { ...trial, approach: " high " } });
  expect([made.status, made.body.change.trial]).toEqual([201, trial]);
  const score = (id: string, value: unknown): Promise<Answer> =>
    api.patch(`/api/changes/${id}`, { score: value });
  for (const value of [11, -1, 7.5, "7"]) expect((await score("CH-TRIAL", value)).status).toBe(400);
  expect((await score("CH-1", 7)).status).toBe(400);
  expect((await score("CH-TRIAL", 7)).body.trial).toEqual({ ...trial, score: 7 });
  expect((await score("CH-TRIAL", 0)).body.trial).toEqual({ ...trial, score: 0 });
  // Another edit leaves it as it is.
  expect((await api.patch("/api/changes/CH-TRIAL", { title: "Again" })).body.trial.score).toBe(0);
  expect((await api.post("/api/changes/CH-TRIAL/cancel", {})).status).toBe(200);
  expect((await score("CH-TRIAL", 9)).status).toBe(409);

  // Characters, and not bytes.
  const long = { ...trial, approach: "ü".repeat(80) };
  expect((await idea("CH-LONG", { trial: long })).body.change.trial).toEqual(long);
  // A trial that somebody broke by hand does not become an ordinary change, which could be merged.
  const record = await corvi.json("changes", "CH-LONG", "change.json");
  await corvi.write("changes/CH-LONG/change.json", JSON.stringify({ ...record, trial: true }));
  expect((await api.post("/api/changes/CH-LONG/complete", { force: true })).status).not.toBe(200);
  await corvi.write("changes/CH-LONG/change.json", JSON.stringify(record));
  expect((await api.get("/api/changes/CH-LONG")).body.trial).toEqual(long);

  for (const wrong of [
    { ...trial, task: " " },
    { ...trial, score: 3 },
    { ...trial, approach: "x".repeat(81) },
  ])
    expect((await idea("CH-NO-TRIAL", { trial: wrong })).status).toBe(400);
  expect((await api.get("/api/changes/CH-NO-TRIAL")).status).toBe(404);
});

test("a plan is saved against the version that was read", async () => {
  const read = async (): Promise<{ text: string; revision: string }> =>
    (await api.get("/api/changes/CH-1/plan")).body;
  const base = await read();
  const saved = await api.put("/api/changes/CH-1/plan", { text: "mine", baseRevision: base.revision });
  expect(saved.status).toBe(200);
  expect(await corvi.file("changes", "CH-1", "PLAN.md")).toBe("mine");
  await corvi.write("changes/CH-1/PLAN.md", "an agent's");
  const late = await api.put("/api/changes/CH-1/plan", { text: "again", baseRevision: saved.body.revision });
  expect(late.status).toBe(409);
  expect((await read()).text).toBe("an agent's");
  expect((await api.put("/api/changes/CH-1/plan", { text: "over it" })).status).toBe(200);
  expect((await read()).text).toBe("over it");
});

test("a record someone else wrote keeps the fields Corvi does not know", async () => {
  await corvi.write("changes/CH-OWN/change.json", {
    id: "CH-OWN",
    branch: "CH-OWN",
    title: "Own",
    createdAt: "2026-01-01T00:00:00.000Z",
    formatVersion: 2,
    checkouts: [],
    extensions: { mine: { kept: [1, 2] } },
  });
  expect((await api.patch("/api/changes/CH-OWN", { title: "Ours" })).status).toBe(200);
  expect(await corvi.json("changes", "CH-OWN", "change.json")).toMatchObject({
    title: "Ours",
    extensions: { mine: { kept: [1, 2] } },
  });
});

test("what an extension knows of a new change is kept in any shape, and null is no value", async () => {
  const extensions = { jira: "A-1", "github-issues": { repo: "/a", number: "7" }, mine: [1] };
  const made = await api.post("/api/changes", { id: "CH-ANY", extensions });
  expect(made.status).toBe(201);
  expect((await corvi.json("changes", "CH-ANY", "change.json")).extensions).toEqual(extensions);
  const plan = "/api/changes/CH-ANY/plan";
  const before = (await api.get(plan)).body;
  for (const [send, sent] of [
    [() => api.post("/api/changes", { id: "", title: "Some title" }), "no id"],
    [() => api.put(plan, { text: "Over it", baseRevision: null }), "no revision"],
    [() => api.patch("/api/changes/CH-ANY", { title: null }), "no title"],
  ] as const)
    expect({ sent, status: (await send()).status }).toEqual({ sent, status: 400 });
  expect((await api.get(plan)).body).toEqual(before);
});

test("cancelling keeps the branch and what was not committed, and reopening brings it back", async () => {
  const worktree = join(corvi.root(), "changes", "CH-2", "alpha");
  await Bun.write(join(worktree, "new.txt"), "not committed\n");
  const cancelled = await api.post("/api/changes/CH-2/cancel", {});
  expect(cancelled.status).toBe(200);
  expect(cancelled.body.change.state).toBe("Cancelled");
  expect(existsSync(worktree)).toBe(false);
  expect(existsSync(join(corvi.root(), "changes-archive", "CH-2", "change.json"))).toBe(true);
  const reopened = await api.post("/api/changes/CH-2/reopen");
  expect(reopened.status).toBe(200);
  expect(await Bun.file(join(worktree, "new.txt")).text()).toBe("not committed\n");
});

test("cancelling asks first when commits would only be here", async () => {
  const worktree = join(corvi.root(), "changes", "CH-2", "alpha");
  await git(worktree, "add", ".");
  await git(worktree, "commit", "--quiet", "-m", "only here");
  const asked = await api.post("/api/changes/CH-2/cancel", {});
  expect(asked.status).toBe(409);
  expect(asked.body.needsForce.length).toBeGreaterThan(0);
  expect(existsSync(worktree)).toBe(true);
  expect((await api.post("/api/changes/CH-2/cancel", { force: true })).status).toBe(200);
  const source = join(corvi.root(), "repositories", "alpha");
  expect(await git(source, "log", "-1", "--format=%s", "CH-2")).toBe("only here");
});

test("a finished change is read, not written", async () => {
  expect((await api.put("/api/changes/CH-2/plan", { text: "late" })).status).toBe(400);
  expect((await api.get("/api/changes/CH-2/plan")).status).toBe(200);
  expect((await api.get("/api/changes")).body.map((change: { id: string }) => change.id)).toContain("CH-2");
});

test("finished changes are left out when a client asks for that", async () => {
  const ids = async (path: string): Promise<string[]> =>
    (await api.get(path)).body.map((change: { id: string }) => change.id);
  const [all, open] = [await ids("/api/changes"), await ids("/api/changes?finished=0")];
  expect(all).toContain("CH-2");
  expect(open).not.toContain("CH-2");
  expect(open.length).toBeGreaterThan(0);
  expect((await api.get("/api/changes/CH-2")).body.state).toBe("Cancelled");
});
