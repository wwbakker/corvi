/** What lies in the folder of the changes and belongs to none: found, and deleted without losing work. */
import { beforeAll, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { chmod, mkdir, readFile, rm, rmdir, symlink, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import type { Answer } from "../src/api.ts";
import { changeWith, commit, worktree } from "../src/checkouts.ts";
import { git, repository } from "../src/repositories.ts";
import { suite } from "../src/suite.ts";

const corvi = suite("suite-leftovers", { config: { extensions: ["leftovers"] } });
const { api } = corvi;

let shop = "";
beforeAll(async () => {
  shop = await repository(corvi.root(), "shop");
});

const LIST = "/api/ext/leftovers/list";
const at = (...path: string[]): string => join(corvi.root(), "changes", ...path);
type Entry = { name: string; directory: boolean; git?: string };
type Leftover = { name: string; path: string; kilobytes: number; entries: Entry[] };
const list = async (): Promise<Leftover[]> => (await api.get(LIST)).body;
const names = async (): Promise<string[]> => (await list()).map(({ name }) => name);
const remove = (name: string): Promise<Answer> => api.delete(`${LIST}/${encodeURIComponent(name)}`);
const page = async (): Promise<unknown> =>
  (await api.get("/api/pages")).body.pages.find(({ id }: { id: string }) => id === "leftovers");
/** Lose the record of a change, so that its folder belongs to none. */
const orphan = (id: string): Promise<void> => rm(at(id, "change.json"));

test("a folder without a change is left over, and only then is there a page for it", async () => {
  const shown = { id: "leftovers", title: "Leftovers", extension: "leftovers" };
  await changeWith(api, "ALIVE", worktree(shop));
  expect(await list()).toEqual([]);
  expect(await page()).toEqual({ ...shown, empty: true });

  await corvi.write("changes/SMALL/notes.txt", "x");
  await corvi.write("changes/LARGE/target/build.jar", "x".repeat(300_000));
  await corvi.write("changes/a file", "x");
  expect(await page()).toEqual({ ...shown, empty: false });
  // The largest first: that is what someone is here for.
  expect(await list()).toEqual([
    {
      name: "LARGE",
      path: at("LARGE"),
      kilobytes: expect.any(Number),
      entries: [{ name: "target", directory: true }],
    },
    {
      name: "SMALL",
      path: at("SMALL"),
      kilobytes: expect.any(Number),
      entries: [{ name: "notes.txt", directory: false }],
    },
  ]);
  expect((await list())[0]!.kilobytes).toBeGreaterThanOrEqual(290);

  const stream = await corvi.events();
  await stream.next(({ event }) => event === "open");
  const heard = stream.received.length;
  const removed = await remove("LARGE");
  expect(removed.status).toBe(200);
  expect(removed.body.map(({ name }: Leftover) => name)).toEqual(["SMALL"]);
  expect(existsSync(at("LARGE"))).toBe(false);
  await stream.next(({ event }) => event === "changes", heard);
  expect((await remove("SMALL")).body).toEqual([]);
  expect(await page()).toEqual({ ...shown, empty: true });
  // Someone else was first.
  expect((await remove("SMALL")).status).toBe(200);
});

// macOS has no such names.
test.skipIf(process.platform === "darwin")(
  "a folder with a file name that is no UTF-8 is deleted too",
  async () => {
    await corvi.write("changes/ODD/notes.txt", "x");
    // As an old Windows program or a zip file can leave one.
    await writeFile(Buffer.concat([Buffer.from(`${at("ODD")}/caf`), Buffer.from([0xe9])]), "x");
    expect(await names()).toContain("ODD");
    expect((await remove("ODD")).status).toBe(200);
    expect(existsSync(at("ODD"))).toBe(false);
  },
);

// macOS has no such names.
test.skipIf(process.platform === "darwin")(
  "a folder that cannot be named is not passed over: a checkout can be in it",
  async () => {
    await mkdir(at("UNNAMED", "home"), { recursive: true });
    const odd = Buffer.concat([Buffer.from(`${at("UNNAMED", "home")}/caf`), Buffer.from([0xe9])]);
    await mkdir(odd);
    const refused = await remove("UNNAMED");
    expect([refused.status, JSON.stringify(refused.body)]).toEqual([
      400,
      expect.stringContaining("not UTF-8"),
    ]);
    await rmdir(odd);
    expect((await remove("UNNAMED")).status).toBe(200);
  },
);

test("a finished change leaves nothing over", async () => {
  await changeWith(api, "DONE", worktree(shop));
  expect((await api.post("/api/changes/DONE/cancel", {})).status).toBe(200);
  expect(await names()).not.toContain("DONE");
});

test("a change is not deleted this way, nor anything outside the folder of the changes", async () => {
  await corvi.write("outside/kept.txt", "x");
  const clone = join(corvi.root(), "outside", "clone");
  await git(corvi.root(), "clone", "--quiet", shop, clone);
  await git(clone, "config", "corvi.source", shop);
  await symlink(join(corvi.root(), "outside"), at("LINK"));
  for (const name of ["ALIVE", "../outside", "ALIVE/../../outside", "LINK"])
    expect([name, (await remove(name)).status]).toEqual([name, 400]);
  expect(existsSync(clone)).toBe(true);
  await rm(at("LINK"));
  expect(existsSync(at("ALIVE", "shop"))).toBe(true);
  expect(existsSync(join(corvi.root(), "outside", "kept.txt"))).toBe(true);
});

test("a worktree in it is named as one, and its repository forgets it", async () => {
  await changeWith(api, "TREE", worktree(shop));
  await orphan("TREE");
  const [left] = await list();
  expect(left?.entries).toContainEqual({ name: "shop", directory: true, git: "worktree" });
  expect((await remove("TREE")).status).toBe(200);
  expect(await git(shop, "worktree", "list")).not.toContain("TREE");
  // The branch stays, and can have a worktree again.
  await changeWith(api, "TREE", worktree(shop));
  expect(await git(at("TREE", "shop"), "branch", "--show-current")).toBe("TREE");
});

test("a clone in it gives its commits to its repository before it goes", async () => {
  await changeWith(api, "CLONE", worktree(shop, { kind: "clone" }));
  await commit(at("CLONE", "shop"), { "work.txt": "work\n" }, "only in the clone");
  await orphan("CLONE");
  const [left] = await list();
  expect(left?.entries).toContainEqual({ name: "shop", directory: true, git: "repository" });
  expect((await remove("CLONE")).status).toBe(200);
  expect(existsSync(at("CLONE"))).toBe(false);
  expect(await git(shop, "log", "-1", "--format=%s", "CLONE")).toBe("only in the clone");
});

test("a checkout deep in a folder is named and taken care of as one at its top", async () => {
  const site = await repository(corvi.root(), "deep-site");
  const clone = at("DEEP", "home", "work", "clone");
  await git(corvi.root(), "clone", "--quiet", shop, clone);
  await git(clone, "config", "corvi.source", shop);
  await git(clone, "switch", "--quiet", "--create", "in-the-deep");
  await commit(clone, { "work.txt": "work\n" }, "deep in the folder");
  const tree = at("DEEP", "home", "work", "tree");
  await git(site, "worktree", "add", "--quiet", "--detach", tree);
  // What a link leads to is not in the folder.
  await symlink(shop, at("DEEP", "home", "link"));
  const [left] = await list();
  expect(left?.entries).toEqual([
    { name: "home", directory: true },
    { name: "home/work/clone", directory: true, git: "repository" },
    { name: "home/work/tree", directory: true, git: "worktree" },
  ]);

  await git(clone, "config", "corvi.source", join(corvi.root(), "nowhere"));
  expect((await remove("DEEP")).status).toBe(400);
  expect(existsSync(join(clone, "work.txt"))).toBe(true);
  // As root everything can be read.
  if (process.getuid?.() !== 0) {
    const closed = at("DEEP", "home", "closed");
    await mkdir(closed, { mode: 0o000 });
    const refused = await remove("DEEP");
    expect([refused.status, JSON.stringify(refused.body)]).toEqual([400, expect.stringContaining(closed)]);
    await rmdir(closed);
  }

  await git(clone, "config", "corvi.source", shop);
  expect((await remove("DEEP")).status).toBe(200);
  expect(existsSync(at("DEEP"))).toBe(false);
  expect(await git(shop, "log", "-1", "--format=%s", "in-the-deep")).toBe("deep in the folder");
  expect(await git(site, "worktree", "list")).not.toContain("DEEP");
});

test("a checkout inside another one is named, and gives its commits away before that one goes", async () => {
  const own = await repository(corvi.root(), "nested-own");
  const outer = at("NESTED", "outer");
  const inner = join(outer, "tools", "inner");
  for (const [folder, branch] of [
    [outer, "in-the-outer"],
    [inner, "in-the-nested"],
  ] as const) {
    await git(corvi.root(), "clone", "--quiet", own, folder);
    await git(folder, "config", "corvi.source", own);
    await git(folder, "switch", "--quiet", "--create", branch);
    await commit(folder, { "work.txt": "work\n" }, branch);
  }
  // Of the clone beside it, which has to be there still when this one's commit is kept.
  const tree = at("NESTED", "a-tree");
  await git(outer, "worktree", "add", "--quiet", "--detach", tree);
  await commit(tree, { "loose.txt": "work\n" }, "loose beside its clone");
  const loose = await git(tree, "rev-parse", "HEAD");
  // A submodule is part of the checkout that it is in.
  await git(outer, "-c", "protocol.file.allow=always", "submodule", "--quiet", "add", own, "part");
  const [left] = await list();
  expect(left?.entries).toEqual([
    { name: "a-tree", directory: true, git: "worktree" },
    { name: "outer", directory: true, git: "repository" },
    { name: "outer/tools/inner", directory: true, git: "repository" },
  ]);

  await git(inner, "config", "corvi.source", join(corvi.root(), "nowhere"));
  expect((await remove("NESTED")).status).toBe(400);
  for (const folder of [outer, inner]) expect(existsSync(join(folder, "work.txt"))).toBe(true);

  await git(inner, "config", "corvi.source", own);
  expect((await remove("NESTED")).status).toBe(200);
  expect(existsSync(at("NESTED"))).toBe(false);
  for (const branch of ["in-the-outer", "in-the-nested"])
    expect(await git(own, "log", "-1", "--format=%s", branch)).toBe(branch);
  expect(await git(own, "branch", "--contains", loose, "--format=%(refname:short)")).toBe(
    `corvi-kept/detached-${loose.slice(0, 8)}`,
  );
});

test("the commits of a submodule go with the worktree that it is in, so it is named as a repository", async () => {
  const site = await repository(corvi.root(), "with-part");
  await git(site, "-c", "protocol.file.allow=always", "submodule", "--quiet", "add", shop, "part");
  await git(site, "commit", "--quiet", "--message", "a submodule");
  const tree = at("PARTS", "tree");
  await git(site, "worktree", "add", "--quiet", "--detach", tree);
  await git(tree, "-c", "protocol.file.allow=always", "submodule", "--quiet", "update", "--init");
  const [left] = await list();
  expect(left?.entries).toEqual([
    { name: "tree", directory: true, git: "worktree" },
    { name: "tree/part", directory: true, git: "repository" },
  ]);
  expect((await remove("PARTS")).status).toBe(200);
  expect(existsSync(at("PARTS"))).toBe(false);
});

test("a folder that is a checkout itself is taken care of as one in it", async () => {
  const site = await repository(corvi.root(), "site-itself");
  await git(site, "worktree", "add", "--quiet", "--detach", at("ITSELF"));
  await commit(at("ITSELF"), { "loose.txt": "work\n" }, "loose in the folder itself");
  // Some tools make an empty one as a mark. It is no repository.
  await mkdir(at("ITSELF", "marked", ".git"), { recursive: true });
  const [left] = await list();
  expect(left?.entries.filter(({ git }) => git !== undefined)).toEqual([
    { name: ".git", directory: false, git: "worktree" },
  ]);
  expect((await remove("ITSELF")).status).toBe(200);
  const kept = await git(site, "branch", "--list", "corvi-kept/*", "--format=%(contents:subject)");
  expect(kept).toBe("loose in the folder itself");
  expect(await git(site, "worktree", "list")).not.toContain("ITSELF");

  await git(corvi.root(), "clone", "--quiet", site, at("ITSELF"));
  await git(at("ITSELF"), "config", "corvi.source", site);
  await git(at("ITSELF"), "switch", "--quiet", "--create", "in-the-folder");
  await commit(at("ITSELF"), { "work.txt": "work\n" }, "of the folder itself");
  await git(shop, "worktree", "add", "--quiet", "--detach", at("ITSELF", "tree"));
  expect((await remove("ITSELF")).status).toBe(200);
  // The clone took the folder along, and the repository of the worktree in it forgets that all the same.
  expect(await git(shop, "worktree", "list")).not.toContain("ITSELF");
  expect(await git(site, "log", "-1", "--format=%s", "in-the-folder")).toBe("of the folder itself");
});

test("a clone that cannot give its commits away stops it, and nothing is deleted", async () => {
  await changeWith(api, "KEPT", worktree(shop, { kind: "clone" }));
  await commit(at("KEPT", "shop"), { "work.txt": "work\n" });
  await git(at("KEPT", "shop"), "config", "corvi.source", join(corvi.root(), "nowhere"));
  await orphan("KEPT");
  expect((await remove("KEPT")).status).toBe(400);
  expect(existsSync(at("KEPT", "shop", "work.txt"))).toBe(true);
  expect(await names()).toEqual(["KEPT"]);
});

const done = (...path: string[]): string => join(corvi.root(), "changes-archive", ...path);
/** More than a folder in the archive may have before it is worth telling about. */
const large = async (folder: string): Promise<void> => {
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, "build.bin"), Buffer.alloc(51 * 1024 * 1024, "x"));
};

test("a large folder that stayed in a change that is done is listed, and goes without the change", async () => {
  await changeWith(api, "STAYED", worktree(shop));
  // Of a change at work nothing is left over.
  await large(at("STAYED", "output"));
  expect(await names()).toEqual(["KEPT"]);
  expect((await remove("STAYED/output")).status).toBe(400);
  await rm(at("STAYED", "output"), { recursive: true });
  expect((await api.post("/api/changes/STAYED/cancel", {})).status).toBe(200);
  for (const name of ["old/deep", "transcripts", "subagents/r-1", ".cache"])
    await large(done("STAYED", name));
  await mkdir(done("STAYED", "mockups"));
  await writeFile(done("STAYED", "mockups", "a.html"), "x");
  await symlink(done("STAYED", "old"), done("STAYED", "link"));

  // The largest first, as with the others.
  const [stray, ...others] = await list();
  expect(others.map(({ name }) => name)).toEqual(["KEPT"]);
  expect(stray).toMatchObject({
    name: "STAYED/old",
    path: done("STAYED", "old"),
    entries: [{ name: "deep", directory: true }],
  });
  expect(stray!.kilobytes).toBeGreaterThanOrEqual(51 * 1024);

  for (const name of ["transcripts", ".cache", "link", "change.json", "..", "../STAYED"])
    expect([name, (await remove(`STAYED/${name}`)).status]).toEqual([name, 400]);
  for (const name of ["NONE/old", "../changes-archive", "STAYED/old/deep"])
    expect([name, (await remove(name)).status]).toEqual([name, 400]);
  expect(existsSync(done("STAYED", "old", "deep", "build.bin"))).toBe(true);

  expect((await remove("STAYED/old")).status).toBe(200);
  expect(existsSync(done("STAYED", "old"))).toBe(false);
  for (const name of ["change.json", "transcripts", "subagents", ".cache", "mockups"])
    expect([name, existsSync(done("STAYED", name))]).toEqual([name, true]);
  expect(await names()).toEqual(["KEPT"]);
  // Someone else was first.
  expect((await remove("STAYED/old")).status).toBe(200);
});

test("a clone that stayed gives its commits away first, and a worktree is forgotten", async () => {
  await changeWith(api, "BOTH", worktree(shop));
  expect((await api.post("/api/changes/BOTH/cancel", {})).status).toBe(200);
  const site = await repository(corvi.root(), "site");
  await git(corvi.root(), "clone", "--quiet", shop, done("BOTH", "clone"));
  await git(done("BOTH", "clone"), "config", "corvi.source", shop);
  await git(done("BOTH", "clone"), "switch", "--quiet", "--create", "in-the-clone");
  await commit(done("BOTH", "clone"), { "work.txt": "work\n" }, "of the clone that stayed");
  const inner = done("BOTH", "clone", "inner");
  await git(corvi.root(), "clone", "--quiet", site, inner);
  await git(inner, "config", "corvi.source", site);
  await git(inner, "switch", "--quiet", "--create", "in-the-inner");
  await commit(inner, { "work.txt": "work\n" }, "of the clone in it");
  await git(site, "worktree", "add", "--quiet", "--detach", done("BOTH", "tree"));
  // On no branch, as halfway a rebase.
  await commit(done("BOTH", "tree"), { "loose.txt": "work\n" }, "on no branch");
  for (const name of ["clone", "tree"]) await large(done("BOTH", name, "build"));

  const strays = (await list()).filter(({ name }) => name.startsWith("BOTH/"));
  expect(strays.map(({ name }) => name).sort()).toEqual(["BOTH/clone", "BOTH/tree"]);
  const entriesOf = (name: string): object[] => strays.find((one) => one.name === name)!.entries;
  expect(entriesOf("BOTH/clone")).toContainEqual({ name: ".git", directory: true, git: "repository" });
  expect(entriesOf("BOTH/tree")).toContainEqual({ name: ".git", directory: false, git: "worktree" });

  expect((await remove("BOTH/clone")).status).toBe(200);
  expect(await git(shop, "log", "-1", "--format=%s", "in-the-clone")).toBe("of the clone that stayed");
  expect(await git(site, "log", "-1", "--format=%s", "in-the-inner")).toBe("of the clone in it");
  expect((await remove("BOTH/tree")).status).toBe(200);
  expect(await git(site, "worktree", "list")).not.toContain("tree");
  const [kept, ...more] = (
    await git(site, "branch", "--list", "corvi-kept/*", "--format=%(refname:short)")
  ).split("\n");
  expect(more).toEqual([]);
  expect(await git(site, "log", "-1", "--format=%s", kept!)).toBe("on no branch");
  expect(existsSync(done("BOTH", "change.json"))).toBe(true);
});

test("a clone that git cannot read is not taken for one without commits, and stays", async () => {
  const damages: Record<string, (own: string) => Promise<void>> = {
    head: (own) => writeFile(join(own, "HEAD"), ""),
    gone: (own) => rm(join(own, "config")),
    // As root everything can be read.
    ...(process.getuid?.() === 0 ? {} : { closed: (own: string) => chmod(join(own, "config"), 0o000) }),
  };
  for (const [name, damage] of Object.entries(damages)) {
    await git(corvi.root(), "clone", "--quiet", shop, done("BOTH", name));
    await git(done("BOTH", name), "config", "corvi.source", shop);
    await large(done("BOTH", name, "build"));
    await damage(done("BOTH", name, ".git"));
    expect([name, (await remove(`BOTH/${name}`)).status]).toEqual([name, 400]);
    expect(existsSync(done("BOTH", name, "build", "build.bin"))).toBe(true);
  }
});

test("a loose commit is kept too for a worktree of a bare repository, and one with a relative path", async () => {
  const bare = join(corvi.root(), "bare.git");
  await git(corvi.root(), "clone", "--quiet", "--bare", shop, bare);
  const near = await repository(corvi.root(), "near");
  for (const [name, source] of [
    ["of-bare", bare],
    ["of-near", near],
  ] as const) {
    const tree = done("BOTH", name);
    await git(source, "worktree", "add", "--quiet", "--detach", tree);
    await commit(tree, { "loose.txt": "work\n" }, `loose ${name}`);
    if (source === near) {
      const part = (await readFile(join(tree, ".git"), "utf8")).trim().slice("gitdir: ".length);
      await writeFile(join(tree, ".git"), `gitdir: ${relative(tree, part)}\n`);
    }
    expect((await remove(`BOTH/${name}`)).status).toBe(200);
    const kept = await git(source, "branch", "--list", "corvi-kept/*", "--format=%(contents:subject)");
    expect(kept).toBe(`loose ${name}`);
    expect(await git(source, "worktree", "list")).not.toContain(name);
  }
});

test("what became large in a change that was reopened is listed when it is done again", async () => {
  await changeWith(api, "GREW", worktree(shop));
  await corvi.write("changes/GREW/work/deep/a.txt", "x");
  const cancel = async (): Promise<void> => {
    expect((await api.post("/api/changes/GREW/cancel", {})).status).toBe(200);
  };
  await cancel();
  expect(await names()).not.toContain("GREW/work");
  expect((await api.post("/api/changes/GREW/reopen")).status).toBe(200);
  await large(at("GREW", "work", "deep"));
  await cancel();
  expect(await names()).toContain("GREW/work");
  // Emptied by hand.
  await rm(done("GREW", "work", "deep"), { recursive: true });
  expect(await names()).not.toContain("GREW/work");
});
