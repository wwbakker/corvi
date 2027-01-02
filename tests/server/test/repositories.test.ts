/** Finding repositories for a change, and changing which ones it has. */
import { beforeAll, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, realpath, rename, rm, symlink } from "node:fs/promises";
import { join } from "node:path";
import type { Answer } from "../src/api.ts";
import { git, remoteOf, repository, repositoryWithRemote } from "../src/repositories.ts";
import { suite } from "../src/suite.ts";

const corvi = suite("suite-repositories");
const { api } = corvi;
let one = "";
let two = "";
const own = (path: string): object => ({ path, location: "new", branch: { kind: "change" } });
const inChange = (name: string): string => join(corvi.root(), "changes", "RP-1", name);

beforeAll(async () => {
  one = await repositoryWithRemote(corvi.root(), "one");
  two = await repository(corvi.root(), "two");
  await api.post("/api/changes", { id: "RP-1", checkouts: [own(one)] });
});

test("a folder is browsed: its folders, which of them are repositories, and hidden ones when asked", async () => {
  const folder = join(corvi.root(), "browse");
  await mkdir(join(folder, "plain"), { recursive: true });
  await mkdir(join(folder, ".hidden"));
  await Bun.write(join(folder, "a file"), "");
  await symlink(two, join(folder, "linked"));
  const names = async (more = ""): Promise<string[]> =>
    (await api.get(`/api/repos?path=${encodeURIComponent(folder)}${more}`)).body.entries.map(
      (entry: { name: string; isRepo: boolean }) => `${entry.name} ${entry.isRepo}`,
    );
  expect(await names()).toEqual(["linked true", "plain false"]);
  expect(await names("&hidden=1")).toContain(".hidden false");
  const isRepo = async (path: string): Promise<unknown> =>
    (await api.get(`/api/repos?path=${encodeURIComponent(path)}`)).body.isRepo;
  expect([await isRepo(folder), await isRepo(two)]).toEqual([false, true]);
  expect((await api.get("/api/repos?path=/nowhere/at/all")).status).toBeOneOf([400, 404, 500]);
  expect((await api.get("/api/repos?path=not/absolute")).status).toBe(400);
});

test("the branches a change can start from are the remote's as they are now, its default first", async () => {
  // Made by a colleague: this repository has not heard of it.
  await git(remoteOf(corvi.root(), "one"), "branch", "of-a-colleague", "main");
  const asked = await api.get(`/api/repos/branches?path=${encodeURIComponent(one)}`);
  expect(asked.body.branches).toContain("origin/of-a-colleague");
  expect(asked.body.default).toBe(asked.body.branches[0]);
  // Its own are what work can be merged into without the remote.
  expect(asked.body).toMatchObject({ own: expect.arrayContaining(["main"]), hasRemote: true });
  expect(asked.body.own).not.toContain("of-a-colleague");
});

test("a repository without a remote has its own branches to start from, and its usual one first", async () => {
  const branches = async (path: string): Promise<unknown> =>
    (await api.get(`/api/repos/branches?path=${encodeURIComponent(path)}`)).body;
  expect(await branches(two)).toEqual({
    branches: ["main"],
    default: "main",
    own: ["main"],
    hasRemote: false,
  });
  const alone = await repository(corvi.root(), "alone");
  await git(alone, "branch", "--move", "main", "trunk");
  await git(alone, "branch", "other");
  // Nothing says which is the usual one: work starts from what is checked out.
  expect(await branches(alone)).toMatchObject({ branches: ["trunk", "other"], default: "trunk" });
  await git(alone, "branch", "master");
  expect(await branches(alone)).toMatchObject({ default: "master" });
  const empty = join(corvi.root(), "empty");
  await git(corvi.root(), "init", "--quiet", empty);
  expect(await branches(empty)).toEqual({ branches: [], own: [], hasRemote: false });
});

test("a repository can join a change, which makes its worktree", async () => {
  const joined = await api.post("/api/changes/RP-1/repos", { checkouts: [own(one), own(two)] });
  expect(joined.status).toBe(200);
  expect(joined.body.change.checkouts.map(({ path }: { path: string }) => path)).toEqual([one, two]);
  expect(await git(inChange("two"), "branch", "--show-current")).toBe("RP-1");
  const checkouts = (await api.get("/api/changes/RP-1/checkouts")).body;
  expect(checkouts.map((view: { directoryName: string }) => view.directoryName).sort()).toEqual([
    "one",
    "two",
  ]);
  expect((await api.get("/api/changes/NONE/checkouts")).status).toBe(404);
  const remote = remoteOf(corvi.root(), "one");
  // Each says which repository it is: by its remote, or else by its folder.
  expect((await api.get("/api/repos/recent")).body.entries).toEqual([
    { path: one, name: "one", isRepo: true, repository: `file://${remote.replace(/\.git$/, "")}` },
    { path: two, name: "two", isRepo: true, repository: two },
  ]);
});

test("the repositories of a project's changes are suggested for it, and the workspace's while they have none", async () => {
  const third = await repository(corvi.root(), "three");
  for (const id of ["used", "unused", "bare"])
    expect((await api.post("/api/projects", { title: id })).status).toBeOneOf([200, 201]);
  expect(
    (await api.post("/api/changes", { id: "RP-9", project: "used", checkouts: [own(third)] })).status,
  ).toBe(201);
  expect((await api.post("/api/changes", { id: "RP-10", project: "bare" })).status).toBe(201);
  const suggested = async (query: string): Promise<string[]> =>
    (await api.get(`/api/repos/recent${query}`)).body.entries.map(({ name }: { name: string }) => name);
  expect(await suggested("?project=used")).toEqual(["three"]);
  for (const id of ["unused", "bare"])
    expect(await suggested(`?project=${id}`)).toEqual(["three", "one", "two"]);
  expect(await suggested("")).toEqual(["three", "one", "two"]);
});

test("a repository leaves a change only when its work is safe, or it is said to be no matter", async () => {
  await Bun.write(join(inChange("two"), "work.txt"), "work\n");
  await git(inChange("two"), "add", ".");
  await git(inChange("two"), "commit", "--quiet", "-m", "work");
  const kept = await api.post("/api/changes/RP-1/repos", { checkouts: [own(one)] });
  expect(kept.status).toBe(409);
  expect(kept.body.needsForce).toEqual(["two"]);
  expect(existsSync(inChange("two"))).toBe(true);
  expect((await api.get("/api/changes/RP-1")).body.checkouts).toHaveLength(2);

  expect((await api.post("/api/changes/RP-1/repos", { checkouts: [own(one)], force: true })).status).toBe(
    200,
  );
  expect(existsSync(inChange("two"))).toBe(false);
  expect((await api.get("/api/changes/RP-1")).body.checkouts).toHaveLength(1);
});

test("a checkout that could not be made is made once its repository is given again, and one that is there is left alone", async () => {
  const far = await repositoryWithRemote(corvi.root(), "far");
  const remote = remoteOf(corvi.root(), "far");
  const at = join(corvi.root(), "changes", "RP-4", "far");
  const give = (): ReturnType<typeof api.post> =>
    api.post("/api/changes/RP-4/repos", { checkouts: [own(far)] });
  const failed = { ok: false, error: expect.stringContaining("fetch failed") };
  await rename(remote, `${remote}-away`);
  const made = await api.post("/api/changes", { id: "RP-4", checkouts: [own(far)] });
  expect(made.body.provision).toContainEqual(expect.objectContaining(failed));

  expect((await give()).body.provision).toContainEqual(expect.objectContaining(failed));
  expect(existsSync(at)).toBe(false);
  await rename(`${remote}-away`, remote);
  expect((await give()).body.provision.filter(({ ok }: { ok: boolean }) => !ok)).toEqual([]);
  expect(await git(at, "branch", "--show-current")).toBe("RP-4");

  await Bun.write(join(at, "work.txt"), "work\n");
  const again = await give();
  expect([again.status, again.body.refresh]).toEqual([200, []]);
  expect(await Bun.file(join(at, "work.txt")).text()).toBe("work\n");
  await rm(join(at, "work.txt"));

  // Those of a finished change were taken away, and stay so.
  expect((await api.post("/api/changes/RP-4/cancel", { force: true })).status).toBe(200);
  const finished = await give();
  expect([finished.status, finished.body.refresh]).toEqual([200, []]);
  expect(await git(far, "worktree", "list")).not.toContain("RP-4");
});

test("a repository that is used where it is gets to its branch once it can, and is not switched back later", async () => {
  const near = await repositoryWithRemote(corvi.root(), "near");
  const remote = remoteOf(corvi.root(), "near");
  const checkouts = [{ ...own(near), location: "original" }];
  const give = (): ReturnType<typeof api.post> => api.post("/api/changes/RP-6/repos", { checkouts });
  const failed = expect.objectContaining({ ok: false, error: expect.stringContaining("fetch failed") });
  await rename(remote, `${remote}-away`);
  expect((await api.post("/api/changes", { id: "RP-6", checkouts })).body.provision).toContainEqual(failed);
  expect((await give()).body.provision).toContainEqual(failed);
  await rename(`${remote}-away`, remote);
  expect((await give()).body.provision.filter(({ ok }: { ok: boolean }) => !ok)).toEqual([]);
  expect(await git(near, "branch", "--show-current")).toBe("RP-6");

  await git(near, "switch", "--quiet", "main");
  expect((await give()).body.refresh).toEqual([]);
  expect(await git(near, "branch", "--show-current")).toBe("main");
});

test("a repository that is used as it is and is gone is said to be gone", async () => {
  const gone = await repository(corvi.root(), "gone");
  const checkouts = [{ path: gone, location: "original", branch: { kind: "current" } }];
  expect((await api.post("/api/changes", { id: "RP-7", checkouts })).status).toBe(201);
  await rename(gone, `${gone}-moved`);
  const given = await api.post("/api/changes/RP-7/repos", { checkouts });
  expect(given.body.provision).toContainEqual(expect.objectContaining({ ok: false }));
});

test("a change gets its checkout while something else fetches in the repository", async () => {
  const busy = await repositoryWithRemote(corvi.root(), "busy");
  const remote = remoteOf(corvi.root(), "busy");
  const colleague = join(corvi.root(), "colleague");
  await git(corvi.root(), "clone", "--quiet", remote, colleague);
  await git(colleague, "commit", "--quiet", "--allow-empty", "-m", "news");
  await git(colleague, "push", "--quiet", "origin", "HEAD:main");
  // While git gets the commits of one fetch, another one has them first.
  const [during, serve] = [join(corvi.root(), "during.sh"), join(corvi.root(), "serve.sh")];
  const other = `git -C '${busy}' fetch --quiet --upload-pack git-upload-pack origin`;
  await Bun.write(during, `(unset GIT_DIR GIT_PROTOCOL GIT_CONFIG_PARAMETERS; ${other}) >&2\nexec "$@"\n`);
  await Bun.write(serve, `exec git -c "uploadpack.packObjectsHook=sh '${during}'" upload-pack "$@"\n`);
  await git(busy, "config", "remote.origin.uploadpack", `sh '${serve}'`);

  const made = await api.post("/api/changes", { id: "RP-5", checkouts: [own(busy)] });
  expect(made.body.provision.filter(({ ok }: { ok: boolean }) => !ok)).toEqual([]);
  const head = await git(join(corvi.root(), "changes", "RP-5", "busy"), "rev-parse", "HEAD");
  expect(head).toBe(await git(colleague, "rev-parse", "HEAD"));
});

test("a repository that is used where it is stays, and is not edited for an inactive change", async () => {
  const path = await repositoryWithRemote(corvi.root(), "resting");
  const checkouts = [{ ...own(path), location: "original" }];
  expect((await api.post("/api/changes", { id: "REST-1", checkouts })).status).toBe(201);
  const root = { _tag: "checkout", change: "REST-1", repo: path };
  const create = (file: string, where: object): Promise<Answer> =>
    api.post("/api/files/create", { root: where, file, kind: "file" });
  expect((await create("before.txt", root)).status).toBe(200);
  expect((await api.post("/api/changes/REST-1/deactivate", {})).status).toBe(200);
  const refused = await create("after.txt", root);
  expect([refused.status >= 400, refused.body.error]).toEqual([true, expect.stringContaining("inactive")]);
  expect((await create("notes.md", { _tag: "change", change: "REST-1" })).status).toBe(200);
  expect(existsSync(join(path, "before.txt"))).toBe(true);
});

test("a repository can also be used where it is, or as a clone that stands by itself", async () => {
  const here = { path: two, location: "original", branch: { kind: "current" } };
  const clone = { ...own(one), kind: "clone" };
  const made = await api.post("/api/changes", { id: "RP-2", checkouts: [here, clone] });
  expect(made.status).toBe(201);
  const at = (name: string): string => join(corvi.root(), "changes", "RP-2", name);
  expect(await realpath(at("two"))).toBe(await realpath(two));
  expect(await git(two, "branch", "--show-current")).toBe("main");
  expect(await git(at("one"), "rev-parse", "--path-format=absolute", "--git-dir")).toBe(
    join(at("one"), ".git"),
  );
  expect(await git(at("one"), "branch", "--show-current")).toBe("RP-2");
});

test("a checkout that cannot be removed is in the event log, with its repository and the reason", async () => {
  const locked = await repository(corvi.root(), "locked");
  const orphan = await repository(corvi.root(), "orphan");
  const checkouts = [own(one), own(locked), { ...own(orphan), kind: "clone" }];
  expect((await api.post("/api/changes", { id: "RP-3", checkouts })).status).toBe(201);
  const at = (name: string): string => join(corvi.root(), "changes", "RP-3", name);
  // As git does itself for one on a disk that is not always there.
  await git(locked, "worktree", "lock", at("locked"));
  await rename(orphan, `${orphan}-moved`);

  const left = await api.post("/api/changes/RP-3/repos", { checkouts: [], force: true });
  expect(left.status).toBe(200);
  expect(["one", "locked", "orphan"].map((name) => existsSync(at(name)))).toEqual([false, true, true]);
  const told: { ok: boolean; error?: string }[] = left.body.provision;
  expect(told.filter(({ ok }) => !ok).map(({ error }) => error)).toEqual([
    expect.stringContaining("locked was left behind: "),
    expect.stringContaining("orphan was left behind: "),
  ]);
  // The change does not have them any more, so this is all that is left to read of it.
  expect((await api.get("/api/changes/RP-3")).body.checkouts ?? []).toEqual([]);
  const { events } = (await api.get("/api/event-log?kind=removal.failed")).body;
  expect(events).toHaveLength(2);
  for (const [event, name, reason] of [
    [events[1], "locked", "locked working tree"],
    [events[0], "orphan", "is gone"],
  ]) {
    expect(event).toMatchObject({
      change: "RP-3",
      workspace: expect.any(String),
      title: `The checkout of ${name} could not be removed`,
    });
    expect(event.detail).toStartWith(`${at(name)}: `);
    expect(event.detail).toContain(reason);
  }
});
