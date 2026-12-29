/** The card of a change's checkouts: how each stands, and what can be done about it there. */
import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { readFile, rm, utimes } from "node:fs/promises";
import { join } from "node:path";
import { until, waitFor } from "@corvi/test-support/wait";
import type { Answer } from "../src/api.ts";
import { changeWith, commit, inPlace, pushedByColleague, put, worktree } from "../src/checkouts.ts";
import { scripted, type Scripted } from "../src/programs.ts";
import { git, remoteOf, repositoryWithRemote } from "../src/repositories.ts";
import { suite } from "../src/suite.ts";

const corvi = suite("suite-git-card", {
  config: { extensions: ["git"], workspaces: [{ id: "main", name: "Main" }] },
  // A card asks the remote again each time it is read, not once in a few minutes.
  env: { CORVI_CARD_FETCH_MS: "1", SHELL: "/bin/sh" },
  before: async (root) => {
    // What opens a folder on the screen: it only notes what it was asked.
    for (const name of ["xdg-open", "open"]) await scripted(() => root, name).answers("", {});
  },
});
const { api } = corvi;
const opener = (name: string): Scripted => scripted(corvi.root, name);

type Item = {
  label: string;
  detail: string;
  state: string;
  actions?: { id: string; label: string; arg: string }[];
  menu?: { id: string; arg: string }[];
};
const item = async (id: string, repository: string): Promise<Item> => {
  const { body } = await api.get(`/api/changes/${id}/cards/git/items?path=${encodeURIComponent(repository)}`);
  expect(body.items).toHaveLength(1);
  return body.items[0];
};
const act = (id: string, action: string, arg?: string): Promise<Answer> =>
  api.post(`/api/changes/${id}/cards/git/actions/${action}`, arg === undefined ? {} : { arg });
const inChange = (id: string, name: string): string => join(corvi.root(), "changes", id, name);
const head = (folder: string): Promise<string> => git(folder, "rev-parse", "HEAD");
/** A repository of the test's own, with a remote, and a change with a worktree of it. */
const checkedOut = async (id: string): Promise<{ readonly source: string; readonly folder: string }> => {
  const name = id.toLowerCase();
  const source = await repositoryWithRemote(corvi.root(), name);
  await changeWith(api, id, worktree(source));
  return { source, folder: inChange(id, name) };
};

test("looking at a checkout leaves its index alone, which another git may be about to lock", async () => {
  const { source, folder } = await checkedOut("GC-0");
  const [file = ""] = (await git(folder, "ls-files")).split("\n");
  // Of a file with another time git looks whether it changed, and likes to write down that it did not.
  await utimes(join(folder, file), new Date(), new Date(2020, 1, 1));
  const index = await git(folder, "rev-parse", "--path-format=absolute", "--git-path", "index");
  const before = await readFile(index);
  expect((await item("GC-0", source)).detail).toContain("clean");
  expect((await readFile(index)).equals(before)).toBe(true);
});

test("a card says of each checkout whether it is clean, and what is only here", async () => {
  const { source, folder } = await checkedOut("GC-1");
  const fresh = await item("GC-1", source);
  expect(fresh).toMatchObject({ label: "gc-1", state: "pending" });
  // Where it is, and that nobody else has the branch.
  for (const part of ["clean", "no upstream", folder]) expect(fresh.detail).toContain(part);
  expect(fresh).not.toHaveProperty("actions");
  expect(fresh.menu?.every(({ arg }) => arg === source)).toBe(true);

  await git(folder, "push", "--quiet", "-u", "origin", "GC-1");
  expect((await item("GC-1", source)).state).toBe("ok");
  await put(folder, { "new.txt": "new\n" });
  const dirty = await item("GC-1", source);
  expect(dirty.state).toBe("pending");
  expect(dirty.detail).toContain("uncommitted changes");
  await commit(folder, {});
  const ahead = await item("GC-1", source);
  expect(ahead.state).toBe("pending");
  expect(ahead.detail).toMatch(/clean.*1 unpushed/);
  expect(ahead.detail).not.toContain("merged");

  // Its work lands, here as a squash on the remote.
  await git(folder, "push", "--quiet");
  await pushedByColleague(corvi.root(), "gc-1", { "new.txt": "new\n" });
  await until(async () => (await item("GC-1", source)).detail.includes("merged"), true);
  // A colleague's commits on the same branch.
  await pushedByColleague(corvi.root(), "gc-1", { "theirs.txt": "x\n" }, "GC-1");
  await until(async () => (await item("GC-1", source)).detail.includes("1 behind upstream"), true);
});

test("a checkout that only misses commits of its base is moved forward, by hand", async () => {
  const { source, folder } = await checkedOut("GC-2");
  const before = await head(folder);
  await pushedByColleague(corvi.root(), "gc-2", { "theirs.txt": "x\n" });
  const offered = [{ id: "fast-forward", label: expect.any(String), arg: source }];
  // The card asks the remote by itself, and moves nothing.
  await waitFor("the offer", async () => (await item("GC-2", source)).actions !== undefined);
  expect((await item("GC-2", source)).detail).toContain("1 behind base origin/main");
  expect(await head(folder)).toBe(before);

  // Not over work that is not committed, whatever it is.
  await put(folder, { "mine.txt": "x\n" });
  expect(await item("GC-2", source)).not.toHaveProperty("actions");
  expect((await act("GC-2", "fast-forward", source)).status).toBe(400);
  expect(await head(folder)).toBe(before);
  await rm(join(folder, "mine.txt"));
  expect((await item("GC-2", source)).actions).toEqual(offered as Item["actions"]);

  // Another commit, which the card has not heard of: the click asks the remote itself.
  await pushedByColleague(corvi.root(), "gc-2", { "more.txt": "x\n" });
  const moved = await act("GC-2", "fast-forward", source);
  expect(moved.status).toBe(200);
  expect(moved.body.items).toHaveLength(1);
  expect(moved.body.items[0]).not.toHaveProperty("actions");
  expect(existsSync(join(folder, "more.txt"))).toBe(true);
  // Clicked twice, the second has nothing to do.
  expect((await act("GC-2", "fast-forward", source)).status).toBe(200);
});

test("a checkout with commits of its own and behind its base is left alone", async () => {
  const { source, folder } = await checkedOut("GC-3");
  await commit(folder, { "mine.txt": "x\n" });
  await pushedByColleague(corvi.root(), "gc-3", { "theirs.txt": "x\n" });
  await until(async () => (await item("GC-3", source)).state, "warn");
  const diverged = await item("GC-3", source);
  expect(diverged.detail).toMatch(/1 of its own.*1 behind origin\/main/);
  expect(diverged).not.toHaveProperty("actions");
  const before = await head(folder);
  expect((await act("GC-3", "fast-forward", source)).status).toBe(400);
  expect(await head(folder)).toBe(before);
});

test("a remote that is away does not stop the card, only moving forward", async () => {
  const { source } = await checkedOut("GC-4");
  await rm(remoteOf(corvi.root(), "gc-4"), { recursive: true });
  expect(await item("GC-4", source)).toMatchObject({ state: "pending" });
  expect((await act("GC-4", "fast-forward", source)).status).toBe(400);
});

test("a worktree that is gone is made again on the same branch, and set up as a new one", async () => {
  const setUp = join(corvi.root(), "set-up");
  const setup = await corvi.write(
    "workspaces/main/setup.script.md",
    `---\nlabel: Setup\ntarget: new\nonCreate: true\n---\necho {id} >> '${setUp}'\n`,
  );
  const times = async (): Promise<number> =>
    (await readFile(setUp, "utf8").catch(() => "")).split("\n").filter((line) => line === "GC-5").length;
  const { source, folder } = await checkedOut("GC-5");
  await until(times, 1);
  await commit(folder, { "mine.txt": "x\n" });
  const before = await head(folder);
  await git(source, "worktree", "remove", "--force", folder);
  expect(await item("GC-5", source)).toEqual({
    label: "gc-5",
    detail: "no worktree",
    state: "none",
    actions: [{ id: "add", label: expect.any(String), arg: source }],
  });
  // Moving forward makes nothing.
  expect((await act("GC-5", "fast-forward", source)).status).toBe(400);
  expect(existsSync(folder)).toBe(false);

  const added = await act("GC-5", "add", source);
  expect(added.status).toBe(200);
  expect(added.body.items[0].detail).toContain(folder);
  expect(await head(folder)).toBe(before);
  await until(times, 2);
  await rm(setup);
}, 60_000);

test("a worktree that cannot be made again says why, and can be tried again", async () => {
  const { source, folder } = await checkedOut("GC-6");
  await git(source, "worktree", "remove", "--force", folder);
  await git(source, "switch", "--quiet", "GC-6");
  expect((await act("GC-6", "add", source)).status).toBe(400);
  await git(source, "switch", "--quiet", "main");
  expect((await act("GC-6", "add", source)).status).toBe(200);
  expect(await git(folder, "branch", "--show-current")).toBe("GC-6");
});

test("a repository used where it is can be switched to the change's branch, unless there is work in it", async () => {
  const source = await repositoryWithRemote(corvi.root(), "gc-7");
  await changeWith(api, "GC-7", inPlace(source));
  const branch = (): Promise<string> => git(source, "branch", "--show-current");
  expect(await branch()).toBe("GC-7");
  const there = await item("GC-7", source);
  expect(there.detail).toContain("in place");
  expect(there).not.toHaveProperty("actions");

  await git(source, "switch", "--quiet", "main");
  await put(source, { "README.md": "work\n" });
  const away = await item("GC-7", source);
  expect(away).toMatchObject({ state: "warn", actions: [{ id: "add", arg: source }] });
  for (const part of ["on main", "uncommitted changes"]) expect(away.detail).toContain(part);
  // Refused by what the card goes on saying.
  expect((await act("GC-7", "add", source)).body.items).toEqual([away]);
  expect(await branch()).toBe("main");

  await git(source, "checkout", "--quiet", "README.md");
  expect((await item("GC-7", source)).detail).not.toContain("uncommitted changes");
  const [switched] = (await act("GC-7", "add", source)).body.items;
  expect(switched).toEqual(there);
  expect(await branch()).toBe("GC-7");
});

test("a branch that was there already is left as it is when its repository is on another", async () => {
  const source = await repositoryWithRemote(corvi.root(), "gc-8");
  await git(source, "branch", "topic");
  await changeWith(api, "GC-8", {
    path: source,
    location: "original",
    branch: { kind: "existing", name: "topic" },
  });
  expect(await git(source, "branch", "--show-current")).toBe("topic");
  expect((await item("GC-8", source)).state).not.toBe("warn");
  await git(source, "switch", "--quiet", "main");
  const away = await item("GC-8", source);
  expect(away).toMatchObject({ state: "warn", detail: expect.stringMatching(/on main.*topic/) });
  expect(away).not.toHaveProperty("actions");
});

test("a checkout is opened in the computer's file browser", async () => {
  const { source, folder } = await checkedOut("GC-9");
  const { menu = [] } = await item("GC-9", source);
  const entry = menu.find(({ id }) => id === "open-files" || id === "open-finder");
  expect((await act("GC-9", entry!.id, source)).status).toBe(200);
  const opened = [...(await opener("xdg-open").calls()), ...(await opener("open").calls())];
  expect(opened).toEqual([folder]);
});

test("an action needs a repository and a name that is known, and a finished change has none", async () => {
  const { source } = await checkedOut("GC-10");
  expect((await act("GC-10", "add")).status).toBe(400);
  expect((await act("GC-10", "dance", source)).status).toBe(400);
  expect((await act("GC-10", "fast-forward", "/nowhere")).status).toBe(400);
  expect((await act("NOWHERE", "add", source)).status).toBe(404);
  expect((await api.get("/api/changes/GC-10/cards/git/items")).status).toBe(400);
  expect((await api.post("/api/changes/GC-10/cancel", {})).status).toBe(200);
  expect((await act("GC-10", "add", source)).status).toBe(409);
  const over = await item("GC-10", source);
  expect(over).toMatchObject({ state: "none" });
  expect(over).not.toHaveProperty("actions");
});
