/** What a new worktree gets of the repository it is made of, beside what git has: the settings of editors
 * and build tools, which git ignores. */
import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { chmod, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import type { Answer } from "../src/api.ts";
import { changeWith, commit, inPlace, put, worktree } from "../src/checkouts.ts";
import { git, repository } from "../src/repositories.ts";
import { suite } from "../src/suite.ts";

const corvi = suite("suite-worktrees", { config: { extensions: ["git"] } });
const { api } = corvi;

/** A repository that ignores the folders of these tools. */
const ignoring = async (name: string, ...folders: string[]): Promise<string> => {
  const path = await repository(corvi.root(), name);
  await commit(path, { ".gitignore": folders.map((folder) => `${folder}/\n`).join("") });
  return path;
};
const inChange = (id: string, ...path: string[]): string => join(corvi.root(), "changes", id, ...path);
const settings = async (more: object): Promise<void> => {
  const { file } = (await api.get("/api/settings")).body;
  expect((await api.put("/api/settings", { ...file, ...more })).status).toBe(200);
};

test("the tools' folders come along, and what they say of the repository is said of the worktree", async () => {
  const source = await ignoring("api", ".idea", ".vscode", "target");
  const icon = new Uint8Array([0x89, 0x50, 0, 1, ...new TextEncoder().encode(source), 0xff]);
  await put(source, {
    ".idea/workspace.xml": `<a dir="${source}" src='${source}/src' other="${source}-client/src" old="${source}.old"/>`,
    ".idea/deep/er/notes.txt": "nothing about folders\n",
    ".vscode/settings.json": JSON.stringify({ root: source }),
    "target/api.jar": "x",
  });
  await Bun.write(join(source, ".idea", "icon.png"), icon);
  await changeWith(api, "WT-1", worktree(source));
  const folder = inChange("WT-1", "api");
  expect(await readFile(join(folder, ".idea/workspace.xml"), "utf8")).toBe(
    `<a dir="${folder}" src='${folder}/src' other="${source}-client/src" old="${source}.old"/>`,
  );
  expect(await Bun.file(join(folder, ".vscode/settings.json")).json()).toEqual({ root: folder });
  expect(await readFile(join(folder, ".idea/deep/er/notes.txt"), "utf8")).toBe("nothing about folders\n");
  // What is no text is copied as it is.
  expect(new Uint8Array(await readFile(join(folder, ".idea/icon.png")))).toEqual(icon);
  // What a build makes is made again, and nothing of this is work to commit.
  expect(existsSync(join(folder, "target"))).toBe(false);
  expect(await git(folder, "status", "--porcelain")).toBe("");
  // The repository keeps its own.
  expect(await Bun.file(join(source, ".vscode/settings.json")).json()).toEqual({ root: source });
});

test("a folder git does not ignore is not copied, nor one that the worktree has already", async () => {
  const site = await ignoring("site", ".idea");
  await commit(site, { ".bsp/ours.json": "committed" });
  await put(site, {
    ".idea/a.xml": "a",
    ".vscode/settings.json": "not ignored",
    ".bsp/ours.json": "changed",
  });
  await changeWith(api, "WT-2", worktree(site));
  const folder = inChange("WT-2", "site");
  expect(existsSync(join(folder, ".idea/a.xml"))).toBe(true);
  expect(existsSync(join(folder, ".vscode"))).toBe(false);
  expect(await readFile(join(folder, ".bsp/ours.json"), "utf8")).toBe("committed");
  expect(await git(folder, "status", "--porcelain")).toBe("");
});

test("a branch that ignores less than the repository's own checkout gets less", async () => {
  const docs = await repository(corvi.root(), "docs");
  await git(docs, "branch", "before");
  await commit(docs, { ".gitignore": ".idea/\n" });
  await put(docs, { ".idea/a.xml": "a" });
  await changeWith(api, "WT-3", worktree(docs, { base: "before" }));
  expect(existsSync(inChange("WT-3", "docs", "README.md"))).toBe(true);
  expect(existsSync(inChange("WT-3", "docs", ".idea"))).toBe(false);
});

test("a very large file is copied as it is, with the paths it has", async () => {
  const shop = await ignoring("shop", ".idea");
  const text = `${shop}\n${"x".repeat(4 * 1024 * 1024)}`;
  await put(shop, { ".idea/index.txt": text });
  await changeWith(api, "WT-4", worktree(shop));
  expect((await readFile(inChange("WT-4", "shop", ".idea/index.txt"), "utf8")) === text).toBe(true);
});

test("a clone gets them too, a repository that is used where it is has them", async () => {
  const lib = await ignoring("lib", ".idea");
  const tool = await ignoring("tool", ".idea");
  for (const path of [lib, tool]) await put(path, { ".idea/a.xml": path });
  await changeWith(api, "WT-5", worktree(lib, { kind: "clone" }), inPlace(tool));
  const cloned = inChange("WT-5", "lib");
  expect(await readFile(join(cloned, ".idea/a.xml"), "utf8")).toBe(cloned);
  expect(await readFile(join(tool, ".idea/a.xml"), "utf8")).toBe(tool);
});

test("a worktree that is made again gets them as they are then, and one that is there keeps its own", async () => {
  const app = await ignoring("app", ".idea");
  await put(app, { ".idea/a.xml": "first" });
  const dir = await changeWith(api, "WT-6", worktree(app));
  const file = join(dir, "app", ".idea/a.xml");
  await put(join(dir, "app"), { ".idea/a.xml": "of the editor" });
  await put(app, { ".idea/a.xml": "second" });
  const add = (): Promise<Answer> => api.post("/api/changes/WT-6/cards/git/actions/add", { arg: app });
  expect((await add()).status).toBe(200);
  expect(await readFile(file, "utf8")).toBe("of the editor");
  await git(app, "worktree", "remove", "--force", join(dir, "app"));
  expect((await add()).status).toBe(200);
  expect(await readFile(file, "utf8")).toBe("second");
});

test("which folders come along is a setting, and an empty one means none", async () => {
  const own = await ignoring("own", ".idea", ".tool");
  await put(own, { ".idea/a.xml": "a", ".tool/bin/run.sh": `cd ${own}\n` });
  await chmod(join(own, ".tool/bin/run.sh"), 0o755);
  await settings({ worktreeCopy: [".tool"] });
  await changeWith(api, "WT-7", worktree(own));
  expect(existsSync(inChange("WT-7", "own", ".idea"))).toBe(false);
  const script = inChange("WT-7", "own", ".tool/bin/run.sh");
  expect(await readFile(script, "utf8")).toBe(`cd ${inChange("WT-7", "own")}\n`);
  expect((await stat(script)).mode & 0o777).toBe(0o755);

  await settings({ worktreeCopy: [] });
  await changeWith(api, "WT-8", worktree(own));
  for (const folder of [".idea", ".tool"]) expect(existsSync(inChange("WT-8", "own", folder))).toBe(false);
  for (const outside of ["../secrets", "/etc", ".idea/deep"]) {
    const { file } = (await api.get("/api/settings")).body;
    const refused = await api.put("/api/settings", { ...file, worktreeCopy: [outside] });
    expect([outside, refused.status]).toEqual([outside, 400]);
  }
});
