/** Changes: making them, editing them, their plans and their files. */
import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Answer } from "../src/api.ts";
import { git, repository } from "../src/repositories.ts";
import { suite } from "../src/suite.ts";

const corvi = suite("suite-changes");
const { api } = corvi;
const idea = (id: string, extra: object = {}): Promise<Answer> =>
  api.post("/api/changes", { id, state: "Ideation", ...extra });

test("an idea needs only a name, and its record is a file in its folder", async () => {
  const made = await idea("CH-1", { title: "First", plan: "# Plan\n" });
  expect(made.status).toBe(201);
  expect(made.body.changeDir).toBe(join(corvi.root(), "changes", "CH-1"));
  expect(made.body.change).toMatchObject({ id: "CH-1", branch: "CH-1", title: "First", state: "Ideation" });
  expect(await corvi.json("changes", "CH-1", "change.json")).toMatchObject({
    id: "CH-1",
    title: "First",
    state: "Ideation",
    formatVersion: 3,
    checkouts: [],
  });
  expect(await corvi.file("changes", "CH-1", "PLAN.md")).toBe("# Plan\n");
  expect((await api.get("/api/changes/CH-1")).body).toMatchObject({ id: "CH-1", title: "First" });
});

test("a change without an id is named after its title", async () => {
  const made = await api.post("/api/changes", { title: "Fix the Date Parser!", state: "Ideation" });
  expect(made.body.change.id).toBe("fix-the-date-parser");
  const again = await api.post("/api/changes", { title: "Fix the date parser", state: "Ideation" });
  expect(again.status).toBe(409);
});

test("a taken id, an id that is no folder name, a wrong phase and no repository are refused", async () => {
  expect((await idea("CH-1")).status).toBe(409);
  for (const id of ["../out", "a/b", ".hidden", " "]) expect((await idea(id)).status).toBe(400);
  expect((await api.post("/api/changes", { id: "CH-X" })).status).toBe(400);
  expect((await api.post("/api/changes", { id: "CH-X", state: "Completed" })).status).toBe(400);
  expect((await api.post("/api/changes", { id: "CH-X", state: "Ideation", project: "none" })).status).toBe(
    400,
  );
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

test("a phase, a name and nothing at all: an edit writes what it names", async () => {
  const revision = async (): Promise<number> =>
    (await corvi.json("changes", "CH-1", "change.json")).revision ?? 0;
  const before = await revision();
  expect((await api.patch("/api/changes/CH-1", { state: "Ideation" })).status).toBe(200);
  expect((await api.patch("/api/changes/CH-1", {})).status).toBe(200);
  expect(await revision()).toBe(before);
  const moved = await api.patch("/api/changes/CH-1", { state: "Implementation", title: "Renamed" });
  expect(moved.body).toMatchObject({ state: "Implementation", title: "Renamed" });
  expect(typeof moved.body.startedAt).toBe("string");
  const back = await api.patch("/api/changes/CH-1", { state: "Ideation" });
  expect(back.body.startedAt).toBe(moved.body.startedAt);
  for (const state of ["", "Somewhere", "Completed", "Cancelled"])
    expect((await api.patch("/api/changes/CH-1", { state })).status).toBeOneOf([400, 409]);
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
    state: "Ideation",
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
  const made = await api.post("/api/changes", { id: "CH-ANY", state: "Ideation", extensions });
  expect(made.status).toBe(201);
  expect((await corvi.json("changes", "CH-ANY", "change.json")).extensions).toEqual(extensions);
  const plan = "/api/changes/CH-ANY/plan";
  const before = (await api.get(plan)).body;
  for (const [send, sent] of [
    [() => api.post("/api/changes", { id: "", title: "Some title", state: "Ideation" }), "no id"],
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
