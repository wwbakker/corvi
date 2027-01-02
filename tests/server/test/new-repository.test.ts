/** Making a repository where one is picked for a change. */
import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { chmod, mkdir, readdir } from "node:fs/promises";
import { join } from "node:path";
import { identity } from "../src/checkouts.ts";
import { git } from "../src/repositories.ts";
import { suite } from "../src/suite.ts";

// The hooks that somebody has for all repositories, here beside each.
const hooks = { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "core.hooksPath", GIT_CONFIG_VALUE_0: "../hooks" };
const trunk = { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "init.defaultBranch", GIT_CONFIG_VALUE_0: "trunk" };
// Git knows who the user is, but not in the second workspace.
const corvi = suite("suite-new-repository", {
  config: {
    workspaces: [
      { id: "named", name: "Named", settings: { env: identity } },
      { id: "nameless", name: "Nameless" },
      { id: "trunk", name: "Trunk", settings: { env: { ...identity, ...trunk } } },
      { id: "hooked", name: "Hooked", settings: { env: { ...identity, ...hooks } } },
    ],
  },
});
const { api } = corvi;

const folderNamed = async (name: string): Promise<string> => {
  const folder = join(corvi.root(), name);
  await mkdir(folder, { recursive: true });
  return folder;
};
const make = (folder: string, name: string, workspace = "named"): ReturnType<typeof api.post> =>
  api.post("/api/repos", { folder, name, workspace });

test("a repository is made with a first commit of the user's, and is found as any other", async () => {
  const folder = await folderNamed("made");
  const path = join(folder, "my shop");
  const made = await make(folder, " my shop ");
  expect([made.status, made.body]).toEqual([201, { path, name: "my shop", isRepo: true }]);
  expect(await git(path, "log", "--format=%an %s")).toBe("t Initial commit");
  expect(await git(path, "status", "--porcelain")).toBe("");
  expect((await api.get(`/api/repos?path=${encodeURIComponent(folder)}`)).body.entries).toEqual([made.body]);
});

test("a change works on a new repository at once, in a worktree and in a clone", async () => {
  const folder = await folderNamed("used");
  const { path } = (await make(folder, "fresh")).body;
  for (const [id, kind] of [
    ["NR-1", "worktree"],
    ["NR-2", "clone"],
  ] as const) {
    const checkouts = [{ path, location: "new", kind, branch: { kind: "change" } }];
    const made = await api.post("/api/changes", { id, workspace: "named", checkouts });
    expect([kind, made.status]).toEqual([kind, 201]);
    expect(made.body.provision.filter(({ ok }: { ok: boolean }) => !ok)).toEqual([]);
    const checkout = join(corvi.root(), "changes", id, "fresh");
    expect(await git(checkout, "branch", "--show-current")).toBe(id);
    expect(await git(checkout, "log", "--format=%s")).toBe("Initial commit");
  }
});

test("what has the name already stays as it is, also when two ask at once", async () => {
  const folder = await folderNamed("taken");
  await Bun.write(join(folder, "notes", "today.md"), "mine\n");
  await Bun.write(join(folder, "file"), "mine\n");
  for (const name of ["notes", "file"])
    expect([name, (await make(folder, name)).status]).toEqual([name, 409]);
  expect(await readdir(join(folder, "notes"))).toEqual(["today.md"]);
  expect(await Bun.file(join(folder, "file")).text()).toBe("mine\n");

  const both = await Promise.all([make(folder, "once"), make(folder, "once")]);
  expect(both.map(({ status }) => status).sort()).toEqual([201, 409]);
  expect(await git(join(folder, "once"), "rev-list", "--count", "HEAD")).toBe("1");
});

test("a name that is no folder's, and a folder that is not there, are refused", async () => {
  const folder = await folderNamed("refused");
  for (const name of ["", "  ", ".", "..", ".git", "a/b", "../escaped"])
    expect([name, (await make(folder, name)).status]).toEqual([name, 400]);
  expect((await make("not/absolute", "a")).status).toBe(400);
  expect((await make(join(folder, "nowhere"), "a")).status).toBe(400);
  expect(await readdir(folder)).toEqual([]);
  expect(existsSync(join(corvi.root(), "escaped"))).toBe(false);
});

test("nothing is left of a repository whose first commit git refuses", async () => {
  const folder = await folderNamed("nameless");
  const refused = await make(folder, "half", "nameless");
  expect(refused.status).toBe(400);
  expect(refused.body.error).toBeString();
  expect(await readdir(folder)).toEqual([]);
  // And the name is free for another try.
  expect((await make(folder, "half")).status).toBe(201);
});

test("hooks that the user has for all repositories do not refuse the first commit", async () => {
  const folder = await folderNamed("hooked");
  for (const hook of ["pre-commit", "prepare-commit-msg", "commit-msg"]) {
    await Bun.write(join(folder, "hooks", hook), "#!/bin/sh\nexit 1\n");
    await chmod(join(folder, "hooks", hook), 0o755);
  }
  expect((await make(folder, "free", "hooked")).status).toBe(201);
});

test("work on a new repository starts from and lands in its first branch, whatever that is called", async () => {
  const folder = await folderNamed("branches");
  const { path } = (await make(folder, "fresh", "trunk")).body;
  const first = await git(path, "rev-parse", "trunk");
  // Something else is checked out, and has more.
  await git(path, "switch", "--quiet", "--create", "aside");
  await Bun.write(join(path, "more.md"), "more\n");
  await git(path, "add", ".");
  await git(path, "commit", "--quiet", "-m", "more");
  // A tag of the same name makes no other name of a branch.
  await git(path, "tag", "aside");
  const asked = await api.get(`/api/repos/branches?path=${encodeURIComponent(path)}&workspace=trunk`);
  expect(asked.body).toMatchObject({ branches: ["trunk", "aside"], default: "trunk", hasRemote: false });
  // As the window sends it when nothing is picked, and when the branch is picked from the list.
  for (const [id, base] of [
    ["NR-3", undefined],
    ["NR-4", "trunk"],
  ] as const) {
    const checkouts = [{ path, location: "new", branch: { kind: "change" }, ...(base && { base }) }];
    expect((await api.post("/api/changes", { id, workspace: "trunk", checkouts })).status).toBe(201);
    const checkout = join(corvi.root(), "changes", id, "fresh");
    expect(await git(checkout, "rev-parse", "HEAD")).toBe(first);
    await Bun.write(join(checkout, "work.md"), `${id}\n`);
    await git(checkout, "add", ".");
    await git(checkout, "commit", "--quiet", "-m", id);
    const said = async (): Promise<string> =>
      JSON.stringify(
        (await api.get(`/api/changes/${id}/cards/git/items?path=${encodeURIComponent(path)}`)).body,
      );
    expect(await said()).not.toContain("merged");
    await git(path, "branch", "--force", "trunk", id);
    expect(await said()).toContain("merged");
    await git(path, "branch", "--force", "trunk", first);
  }
});
