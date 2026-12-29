/** The Files tab of a change: what is not committed yet, committing and pushing it, and putting it on a
 * shelf. */
import { beforeAll, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { chmod, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import type { Answer } from "../src/api.ts";
import { changeWith, commit, identity, put, worktree } from "../src/checkouts.ts";
import { git, remoteOf, repository, repositoryWithRemote } from "../src/repositories.ts";
import { suite } from "../src/suite.ts";

const corvi = suite("suite-review", { config: { extensions: ["review"] }, env: identity });
const { api } = corvi;

let shop = "";
let site = "";
beforeAll(async () => {
  shop = await repositoryWithRemote(corvi.root(), "shop");
  await commit(shop, { "edited.txt": "one\n", "gone.txt": "one\n", "old name.txt": "one\ntwo\nthree\n" });
  await git(shop, "push", "--quiet");
  site = await repositoryWithRemote(corvi.root(), "site");
});

const review = (id: string, path: string): string => `/api/ext/review/changes/${id}/${path}`;
type Local = {
  files: { path: string; staged: boolean }[];
  unpushed: number;
  tracked: boolean;
  worktree?: string;
  error?: string;
};
const local = async (id: string, repo = shop): Promise<Local> =>
  (await api.get(review(id, `local?path=${encodeURIComponent(repo)}`))).body;
const paths = async (id: string, repo?: string): Promise<string[]> =>
  (await local(id, repo)).files.map(({ path }) => path).sort();
const diff = async (id: string, file: string, more = ""): Promise<string> =>
  (
    await api.get(
      review(id, `local/diff?path=${encodeURIComponent(shop)}&file=${encodeURIComponent(file)}${more}`),
    )
  ).body.text;
/** A change with a worktree of the shop, and that worktree. */
const inShop = async (id: string): Promise<string> => join(await changeWith(api, id, worktree(shop)), "shop");

test("what is not committed is listed as git sees it: staged, not staged, untracked", async () => {
  const folder = await inShop("RV-1");
  expect(await local("RV-1")).toEqual({
    repo: shop,
    name: "shop",
    worktree: folder,
    files: [],
    unpushed: 0,
    tracked: false,
  } as unknown as Local);
  await put(folder, { "edited.txt": "two\n", "new/ü 1.txt": "new\n", "new/2.txt": "new\n" });
  await git(folder, "add", "edited.txt");
  await put(folder, { "edited.txt": "three\n" });
  await rm(join(folder, "gone.txt"));
  await git(folder, "mv", "old name.txt", "new name.txt");
  const { files } = await local("RV-1");
  const file = (path: string, index: string, tree: string, more: object = {}): object => ({
    path,
    index,
    worktree: tree,
    staged: ![".", "?"].includes(index),
    unstaged: ![".", "?"].includes(tree),
    untracked: index === "?",
    ...more,
  });
  // Each file of a new folder, not the folder.
  expect(files.sort((a, b) => (a.path < b.path ? -1 : 1))).toEqual([
    file("edited.txt", "M", "M"),
    file("gone.txt", ".", "D"),
    file("new name.txt", "R", ".", { from: "old name.txt" }),
    file("new/2.txt", "?", "?"),
    file("new/ü 1.txt", "?", "?"),
  ] as typeof files);

  expect(await diff("RV-1", "edited.txt", "&staged=1")).toEndWith("\n-one\n+two");
  expect(await diff("RV-1", "edited.txt")).toEndWith("\n-two\n+three");
  expect(await diff("RV-1", "gone.txt")).toContain("deleted file");
  expect(await diff("RV-1", "new/ü 1.txt", "&untracked=1")).toEndWith("\n+new");
  // One that git does not know is not found by itself: the page says that it is new.
  expect(await diff("RV-1", "new/ü 1.txt")).toBe("");
});

test("the files that were chosen are committed in each repository, and nothing else is", async () => {
  const dir = await changeWith(api, "RV-2", worktree(shop), worktree(site));
  await put(join(dir, "shop"), { "edited.txt": "two\n", "new.txt": "new\n", "later.txt": "later\n" });
  await rm(join(dir, "shop", "gone.txt"));
  await git(join(dir, "shop"), "add", "later.txt");
  await put(join(dir, "site"), { "README.md": "edited\n" });
  const files = { [shop]: ["edited.txt", "new.txt", "gone.txt"], [site]: ["README.md"], "/nowhere": ["x"] };
  const { status, body } = await api.post(review("RV-2", "commit"), { message: "  Two things\n", files });
  expect(status).toBe(200);
  const head = (name: string): Promise<string> => git(join(dir, name), "rev-parse", "HEAD");
  const [one, two, none] = body;
  expect([one, two]).toEqual([
    { repo: shop, name: "shop", ok: true, hash: expect.any(String) },
    { repo: site, name: "site", ok: true, hash: expect.any(String) },
  ]);
  expect(await head("shop")).toStartWith(one.hash);
  expect(await head("site")).toStartWith(two.hash);
  // One that cannot does not stop the others.
  expect(none).toEqual({ repo: "/nowhere", name: "nowhere", ok: false, error: expect.any(String) });
  expect(await git(join(dir, "shop"), "show", "--format=%B", "--name-status")).toBe(
    "Two things\n\n\nM\tedited.txt\nD\tgone.txt\nA\tnew.txt",
  );
  // What was staged and not chosen is still staged.
  expect((await local("RV-2")).files).toMatchObject([{ path: "later.txt", staged: true }]);
});

test("a commit that git's hook refuses says what the hook said", async () => {
  const folder = await inShop("RV-3");
  const hook = join(shop, ".git", "hooks", "pre-commit");
  await Bun.write(hook, "#!/bin/sh\necho 'not on my watch' >&2\nexit 1\n");
  await chmod(hook, 0o755);
  await put(folder, { "edited.txt": "two\n" });
  const refused = await api.post(review("RV-3", "commit"), {
    message: "x",
    files: { [shop]: ["edited.txt"] },
  });
  await rm(hook);
  expect(refused.status).toBe(200);
  expect(refused.body).toMatchObject([{ ok: false, error: expect.stringContaining("not on my watch") }]);
  expect(await paths("RV-3")).toEqual(["edited.txt"]);
});

test("commits that only this computer has are counted, and pushing takes them away", async () => {
  const folder = await inShop("RV-4");
  const count = async (): Promise<object> => {
    const { tracked, unpushed } = await local("RV-4");
    return { tracked, unpushed };
  };
  await commit(folder, { "a.txt": "a\n" });
  await commit(folder, { "b.txt": "b\n" });
  // Never pushed: all since it left the branch it began at.
  expect(await count()).toEqual({ tracked: false, unpushed: 2 });
  const push = (body: object): Promise<Answer> => api.post(review("RV-4", "push"), body);
  // Without a list, all of the change's repositories.
  expect((await push({})).body).toEqual([{ repo: shop, name: "shop", ok: true, hash: expect.any(String) }]);
  expect(await count()).toEqual({ tracked: true, unpushed: 0 });
  const onRemote = (): Promise<string> => git(remoteOf(corvi.root(), "shop"), "rev-parse", "RV-4");
  expect(await onRemote()).toBe(await git(folder, "rev-parse", "HEAD"));
  await commit(folder, { "c.txt": "c\n" });
  expect(await count()).toEqual({ tracked: true, unpushed: 1 });
  expect((await push({ repos: [shop, "/nowhere"] })).body).toMatchObject([{ ok: true }, { ok: false }]);
  expect(await onRemote()).toBe(await git(folder, "rev-parse", "HEAD"));

  // A push the remote does not take: its branch has what this one has not.
  await git(folder, "commit", "--quiet", "--amend", "-m", "another");
  const [refused] = (await push({ repos: [shop] })).body;
  expect(refused).toMatchObject({ ok: false, error: expect.stringContaining("rejected") });
  expect(await count()).toEqual({ tracked: true, unpushed: 1 });
});

test("a repository without a remote has nothing to push and nowhere to", async () => {
  const alone = await repository(corvi.root(), "alone");
  const dir = await changeWith(api, "RV-5", worktree(alone));
  await commit(join(dir, "alone"), { "a.txt": "a\n" });
  expect(await local("RV-5", alone)).toMatchObject({ tracked: false });
  expect((await api.post(review("RV-5", "push"), {})).body).toMatchObject([{ repo: alone, ok: false }]);
});

test("a repository whose worktree is gone says so in its place", async () => {
  await changeWith(api, "RV-6", worktree(shop));
  await git(shop, "worktree", "remove", "--force", join(corvi.root(), "changes", "RV-6", "shop"));
  expect(await local("RV-6")).toMatchObject({ files: [], unpushed: 0, error: expect.any(String) });
  expect(await local("RV-6")).not.toHaveProperty("worktree");
  const asked = await api.get(review("RV-6", `local/diff?path=${encodeURIComponent(shop)}&file=README.md`));
  expect(asked.status).toBe(400);
  expect((await api.post(review("RV-6", "shelves"), { repository: "shop" })).status).toBe(400);
});

test("what misses a part is refused, and a change that is not there is not found", async () => {
  await changeWith(api, "RV-7", worktree(shop));
  const path = encodeURIComponent(shop);
  for (const wrong of ["local", "local/diff?file=x", `local/diff?path=${path}`, "shelves/patch"])
    expect([wrong, (await api.get(review("RV-7", wrong))).status]).toEqual([wrong, 400]);
  for (const [where, body] of [
    ["commit", { message: " ", files: { [shop]: ["README.md"] } }],
    ["commit", { message: "x", files: { [shop]: [] } }],
    ["commit", { message: "x" }],
    ["push", { repos: [] }],
    ["shelves", {}],
    ["shelves/apply", {}],
  ] as const)
    expect([where, (await api.post(review("RV-7", where), body)).status]).toEqual([where, 400]);
  expect((await api.delete(review("RV-7", "shelves"))).status).toBe(400);
  for (const where of [`local?path=${path}`, "shelves", "shelves/patch?shelf=x"])
    expect((await api.get(review("NOWHERE", where))).status).toBe(404);
  expect((await api.post(review("RV-7", "shelves"), { repository: "nothing" })).status).toBe(404);
  expect((await api.post(review("RV-7", "shelves/apply"), { shelf: "shop/nothing" })).status).toBe(404);
  for (const shelf of ["shop/nothing", "../../RV-6/change.json", "../change.json"])
    expect((await api.get(review("RV-7", `shelves/patch?shelf=${encodeURIComponent(shelf)}`))).status).toBe(
      404,
    );
});

type Shelf = { id: string; name: string; reason: string };
const shelve = async (id: string, more: object = {}): Promise<Answer["body"]> => {
  const answer = await api.post(review(id, "shelves"), { repository: "shop", ...more });
  expect(answer.status).toBe(200);
  return answer.body;
};
const shelves = async (id: string): Promise<Shelf[]> => (await api.get(review(id, "shelves"))).body;
const patchOf = (id: string, shelf: string): Promise<Answer> =>
  api.get(review(id, `shelves/patch?shelf=${encodeURIComponent(shelf)}`));
const applied = async (id: string, shelf: string): Promise<Answer["body"]> =>
  (await api.post(review(id, "shelves/apply"), { shelf })).body;

test("work is put on a shelf, which leaves the checkout clean, and comes back as it was", async () => {
  const folder = await inShop("RV-8");
  expect(await shelve("RV-8")).toEqual({ _tag: "Clean" });
  await put(folder, {
    "edited.txt": "two\n",
    "new/run.sh": "#!/bin/sh\n",
    "no newline": "end",
    binary: "a\0b",
  });
  await chmod(join(folder, "new/run.sh"), 0o755);
  await rm(join(folder, "gone.txt"));
  await git(folder, "add", "edited.txt");
  const { _tag, shelf } = await shelve("RV-8", { name: " Half done! " });
  expect(_tag).toBe("Shelved");
  expect(shelf).toEqual({
    id: expect.stringMatching(/^shop\/.+half-done$/),
    repository: "shop",
    name: "Half done!",
    reason: "manual",
    createdAt: expect.any(String),
    branch: "RV-8",
    base: await git(folder, "rev-parse", "HEAD"),
    files: expect.any(Array),
    patchBytes: expect.any(Number),
  });
  expect(shelf.files.sort((a: { path: string }, b: { path: string }) => (a.path < b.path ? -1 : 1))).toEqual([
    { path: "binary", change: "untracked", bytes: 3 },
    { path: "edited.txt", change: "modified", bytes: 4 },
    { path: "gone.txt", change: "deleted", bytes: 0 },
    { path: "new/run.sh", change: "untracked", bytes: 10 },
    { path: "no newline", change: "untracked", bytes: 3 },
  ]);
  expect(await paths("RV-8")).toEqual([]);
  expect(existsSync(join(folder, "gone.txt"))).toBe(true);
  // It is a patch in the change's folder, which goes with it to the archive.
  const patch = await corvi.file("changes/RV-8/shelves", shelf.id, "changes.patch");
  expect((await patchOf("RV-8", shelf.id)).body).toEqual({ text: patch });
  expect(shelf.patchBytes).toBe(Buffer.byteLength(patch));

  await put(folder, { "another.txt": "x\n" });
  const second = (await shelve("RV-8")).shelf;
  expect(second.name).not.toBe("");
  expect((await shelves("RV-8")).map(({ id }) => id)).toEqual([second.id, shelf.id]);

  expect(await applied("RV-8", shelf.id)).toEqual({ _tag: "Applied" });
  expect(await paths("RV-8")).toEqual(["binary", "edited.txt", "gone.txt", "new/run.sh", "no newline"]);
  expect(await Bun.file(join(folder, "binary")).text()).toBe("a\0b");
  expect(await Bun.file(join(folder, "no newline")).text()).toBe("end");
  expect((await stat(join(folder, "new/run.sh"))).mode & 0o100).toBe(0o100);
  // All of it as not staged, and the shelf is empty now.
  expect((await local("RV-8")).files.some(({ staged }) => staged)).toBe(false);
  expect((await shelves("RV-8")).map(({ id }) => id)).toEqual([second.id]);
});

test("a shelf is never put over other work, and one that does not fit is kept", async () => {
  const folder = await inShop("RV-9");
  await put(folder, { "edited.txt": "shelved\n" });
  const { id } = (await shelve("RV-9")).shelf;
  await put(folder, { "README.md": "busy\n" });
  expect(await applied("RV-9", id)).toEqual({ _tag: "NotClean", files: ["README.md"] });
  expect(await Bun.file(join(folder, "edited.txt")).text()).toBe("one\n");
  await commit(folder, { "edited.txt": "committed\n" });
  expect(await applied("RV-9", id)).toEqual({ _tag: "Conflicts", files: ["edited.txt"] });
  expect(await Bun.file(join(folder, "edited.txt")).text()).toContain("<<<<<<<");
  expect(await shelves("RV-9")).toHaveLength(1);
  // Nor is a conflict put on a shelf.
  expect(await shelve("RV-9")).toEqual({ _tag: "Conflicted", files: ["edited.txt"] });
  expect(await shelves("RV-9")).toHaveLength(1);
});

test("a deleted shelf is gone, and deleting it again is fine", async () => {
  const folder = await inShop("RV-10");
  await put(folder, { "edited.txt": "two\n" });
  const { id } = (await shelve("RV-10")).shelf;
  for (let times = 0; times < 2; times++) {
    const gone = await api.delete(review("RV-10", `shelves?shelf=${encodeURIComponent(id)}`));
    expect([gone.status, gone.body]).toEqual([200, {}]);
  }
  expect(await shelves("RV-10")).toEqual([]);
  expect((await patchOf("RV-10", id)).status).toBe(404);
  expect((await api.post(review("RV-10", "shelves/apply"), { shelf: id })).status).toBe(404);
  expect(await paths("RV-10")).toEqual([]);
});

test("a very large patch is only put on a shelf when that is asked for", async () => {
  const folder = await inShop("RV-11");
  const limit = 50 * 1024 * 1024;
  await put(folder, { "large.txt": `${"x".repeat(1023)}\n`.repeat(50 * 1024 + 1), "small.txt": "x\n" });
  const refused = await shelve("RV-11");
  expect(refused).toEqual({
    _tag: "TooLarge",
    patchBytes: expect.any(Number),
    limitBytes: limit,
    largest: [
      { path: "large.txt", change: "untracked", bytes: limit + 1024 },
      { path: "small.txt", change: "untracked", bytes: 2 },
    ],
  });
  expect(refused.patchBytes).toBeGreaterThan(limit);
  expect(await paths("RV-11")).toEqual(["large.txt", "small.txt"]);
  expect(await shelves("RV-11")).toEqual([]);
  const { _tag, shelf } = await shelve("RV-11", { allowLarge: true });
  expect(_tag).toBe("Shelved");
  expect(await paths("RV-11")).toEqual([]);
  expect(await applied("RV-11", shelf.id)).toEqual({ _tag: "Applied" });
  expect((await stat(join(folder, "large.txt"))).size).toBe(limit + 1024);
}, 60_000);

test("cancelling puts the work on a shelf, which can be read, and reopening takes it off again", async () => {
  const folder = await inShop("RV-12");
  await put(folder, { "edited.txt": "two\n", "new.txt": "new\n" });
  expect((await api.post("/api/changes/RV-12/cancel", {})).status).toBe(200);
  expect(existsSync(folder)).toBe(false);
  const [shelf] = await shelves("RV-12");
  expect(shelf).toMatchObject({ repository: "shop", reason: "cancel" });
  expect((await patchOf("RV-12", shelf!.id)).body.text).toContain("+two");
  // A finished change is a record: nothing of it is applied, removed or added.
  expect((await api.post(review("RV-12", "shelves/apply"), { shelf: shelf!.id })).status).toBe(400);
  expect((await api.delete(review("RV-12", `shelves?shelf=${encodeURIComponent(shelf!.id)}`))).status).toBe(
    400,
  );
  expect((await api.post(review("RV-12", "shelves"), { repository: "shop" })).status).toBe(400);
  expect((await api.post("/api/changes/RV-12/reopen")).status).toBe(200);
  expect(await paths("RV-12")).toEqual(["edited.txt", "new.txt"]);
  expect(await shelves("RV-12")).toEqual([]);
});
