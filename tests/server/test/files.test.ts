/** Files: what a client reads and changes in a change's folder, a checkout, a project, a workspace and
 * what Corvi ships, and that it never gets outside them. */
import { beforeAll, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { chmod, lstat, mkdir, readFile, readlink, rename, rm, stat, symlink } from "node:fs/promises";
import { join } from "node:path";
import type { Answer } from "../src/api.ts";
import { standIn } from "../src/programs.ts";
import { git, repository } from "../src/repositories.ts";
import { suite } from "../src/suite.ts";

type Root = { readonly _tag: string } & Readonly<Record<string, string>>;

const corvi = suite("suite-files", {
  config: {
    workspaces: [
      { id: "home", name: "Home" },
      { id: "far", name: "Far", remote: { url: "http://127.0.0.1:9", workspace: "default" } },
    ],
  },
});
const { api } = corvi;

const CHANGE = "FILES-1";
const folder: Root = { _tag: "change", change: CHANGE };
const workspace: Root = { _tag: "workspace", workspace: "home" };
const project: Root = { _tag: "project", workspace: "home", project: "notes" };
const builtin: Root = { _tag: "builtin" };
let checkout: Root;
/** A second repository of the same change. */
let other: Root;

const inChange = (...path: string[]): string => join(corvi.root(), "changes", CHANGE, ...path);
const inCheckout = (...path: string[]): string => inChange("alpha", ...path);

const query = (root: Root, more: Record<string, string> = {}): string => {
  const { _tag, ...fields } = root;
  return new URLSearchParams({ root: _tag, ...fields, ...more }).toString();
};
const list = async (root: Root, dir = ""): Promise<string[]> => {
  const answer = await api.get(`/api/files/list?${query(root, { dir })}`);
  expect(answer.status).toBe(200);
  return answer.body.entries.map((entry: { path: string; kind: string }) =>
    entry.kind === "directory" ? `${entry.path}/` : entry.path,
  );
};
const all = async (root: Root): Promise<string[]> =>
  (await api.get(`/api/files/all?${query(root)}`)).body.files;
const read = (root: Root, file: string): Promise<Answer> =>
  api.get(`/api/files/read?${query(root, { file })}`);
const textOf = async (root: Root, file: string): Promise<string> => (await read(root, file)).body.text;
const save = (root: Root, file: string, text: string, baseRevision?: string): Promise<Answer> =>
  api.put("/api/files/save", { root, file, text, ...(baseRevision === undefined ? {} : { baseRevision }) });
const create = (root: Root, file: string, more: object = {}): Promise<Answer> =>
  api.post("/api/files/create", { root, file, ...more });
const move = (root: Root, from: string, to: string, more: object = {}): Promise<Answer> =>
  api.post("/api/files/move", { root, from, to, ...more });
const copy = (root: Root, from: string, to: string, more: object = {}): Promise<Answer> =>
  api.post("/api/files/copy", { root, from, to, ...more });
const assess = (root: Root, file: string): Promise<Answer> =>
  api.get(`/api/files/deletion?${query(root, { file })}`);
const remove = (root: Root, file: string, revision: string): Promise<Answer> =>
  api.delete(`/api/files?${query(root, { file, revision })}`);
/** Ask what it would lose, and delete it. */
const assessAndRemove = async (root: Root, file: string): Promise<Answer> =>
  remove(root, file, (await assess(root, file)).body.revision);

beforeAll(async () => {
  const paths = await Promise.all(["alpha", "beta"].map((name) => repository(corvi.root(), name)));
  await corvi.write("repositories/alpha/.gitignore", "out/\n");
  await corvi.write("repositories/alpha/src/main.ts", "export {};\n");
  await corvi.write("repositories/alpha/src/deep/inner.ts", "inner\n");
  await git(paths[0]!, "add", ".");
  await git(paths[0]!, "commit", "--quiet", "-m", "sources");
  const made = await api.post("/api/changes", {
    id: CHANGE,
    plan: "# Plan\n",
    checkouts: paths.map((path) => ({ path, location: "new", branch: { kind: "change" } })),
  });
  expect(made.status).toBe(201);
  checkout = { _tag: "checkout", change: CHANGE, repo: paths[0]! };
  other = { _tag: "checkout", change: CHANGE, repo: paths[1]! };
  expect((await api.post("/api/projects?workspace=home", { title: "Notes" })).status).toBe(201);
  await corvi.write("secret/key.txt", "SECRET");
}, 60_000);

test("a checkout is listed as git sees it, folders first, a level at a time", async () => {
  await corvi.write(`changes/${CHANGE}/alpha/out/build.js`, "built");
  await corvi.write(`changes/${CHANGE}/alpha/new.txt`, "not added yet");
  expect(await list(checkout)).toEqual(["src/", ".gitignore", "new.txt", "README.md"]);
  expect(await list(checkout, "src")).toEqual(["src/deep/", "src/main.ts"]);
  expect((await api.get(`/api/files/all?${query(checkout)}`)).body).toEqual({
    files: [".gitignore", "new.txt", "README.md", "src/deep/inner.ts", "src/main.ts"],
    truncated: false,
  });
  // One that is ignored can still be read by name.
  expect(await textOf(checkout, "out/build.js")).toBe("built");
});

test("a change's folder is listed without its checkouts, which are places of their own", async () => {
  await corvi.write(`changes/${CHANGE}/notes/idea.md`, "idea");
  const listed = await list(folder);
  expect(listed).toEqual(expect.arrayContaining(["notes/", "change.json", "PLAN.md"]));
  expect(listed.join()).not.toContain("alpha");
  expect((await all(folder)).join()).not.toContain("main.ts");
  expect((await read(folder, "alpha/src/main.ts")).status).toBe(400);
});

test("a file reads as text with a revision, as an image, or as what it is", async () => {
  const text = await read(checkout, "src/main.ts");
  expect(text.body).toEqual({
    _tag: "Text",
    text: "export {};\n",
    revision: expect.stringMatching(/^[0-9a-f]{64}$/),
    bytes: 11,
  });
  const png = Buffer.from("89504e470d0a1a0a", "hex");
  await Bun.write(inChange("a.PNG"), png);
  expect((await read(folder, "a.PNG")).body).toEqual({
    _tag: "Image",
    mime: "image/png",
    base64: png.toString("base64"),
    bytes: 8,
  });
  await Bun.write(inChange("a.bin"), new Uint8Array([65, 0, 66]));
  await Bun.write(inChange("latin.txt"), new Uint8Array([0xe9, 0x74, 0xe9]));
  expect((await read(folder, "a.bin")).body).toEqual({ _tag: "Binary", bytes: 3 });
  expect((await read(folder, "latin.txt")).body).toEqual({ _tag: "Binary", bytes: 3 });
  const limit = 1024 * 1024;
  await Bun.write(inChange("large.log"), "x".repeat(limit + 1));
  expect((await read(folder, "large.log")).body).toEqual({ _tag: "TooLarge", bytes: limit + 1, limit });
  await Bun.write(inChange("full.log"), "x".repeat(limit));
  expect((await read(folder, "full.log")).body._tag).toBe("Text");
  expect((await read(folder, "nothing.txt")).status).toBe(404);
  expect((await read(folder, "notes")).status).toBe(400);
});

test("a save is made against the version that was read, and keeps the file's mode", async () => {
  await corvi.write(`changes/${CHANGE}/alpha/run.sh`, "one\n");
  await chmod(inCheckout("run.sh"), 0o755);
  const { revision } = (await read(checkout, "run.sh")).body;
  const saved = await save(checkout, "run.sh", "two\n", revision);
  expect(saved.status).toBe(200);
  expect(saved.body.revision).toBe((await read(checkout, "run.sh")).body.revision);
  expect((await stat(inCheckout("run.sh"))).mode & 0o777).toBe(0o755);

  expect((await save(checkout, "run.sh", "late\n", revision)).status).toBe(409);
  expect(await readFile(inCheckout("run.sh"), "utf8")).toBe("two\n");
  expect((await save(checkout, "run.sh", "over it\n")).status).toBe(200);
  // A save makes no file, and writes over nothing it could not have shown.
  expect((await save(checkout, "not-there.txt", "x")).status).toBe(404);
  expect((await save(folder, "a.bin", "x")).status).toBe(400);
  expect((await save(folder, "a.PNG", "x")).status).toBe(400);
  // The plan's own route and this one speak of the same revision.
  const plan = (await api.get(`/api/changes/${CHANGE}/plan`)).body;
  expect((await save(folder, "PLAN.md", "# Mine\n", plan.revision)).status).toBe(200);
  expect((await api.get(`/api/changes/${CHANGE}/plan`)).body.text).toBe("# Mine\n");
});

test("clients hear that files changed", async () => {
  const stream = await corvi.events();
  await stream.next(({ event }) => event === "changes");
  const heard = async (act: () => Promise<Answer>): Promise<void> => {
    const before = stream.received.length;
    expect((await act()).status).toBe(200);
    await stream.next(({ event }) => event === "changes", before);
  };
  await heard(() => create(checkout, "heard.txt"));
  await heard(() => save(checkout, "heard.txt", "x"));
  await heard(() => move(checkout, "heard.txt", "heard-of.txt"));
  await heard(() => assessAndRemove(checkout, "heard-of.txt"));
});

test("nothing outside its folder is read, written, made, moved or deleted", async () => {
  const secret = join(corvi.root(), "secret", "key.txt");
  await symlink(secret, inCheckout("leak.txt"));
  await symlink(join(corvi.root(), "secret"), inCheckout("leaks"));
  await symlink(secret, inChange("leak.txt"));
  await symlink(join(corvi.root(), "nowhere"), inCheckout("nowhere"));
  const out = [
    "../../../secret/key.txt",
    "src/../../../../secret/key.txt",
    secret,
    "leak.txt",
    "leaks/key.txt",
    ".git",
    ".git/config",
    "src/../.git/config",
    "src/main.ts\0.png",
  ];
  for (const file of out) {
    const told = [
      file,
      ...(await Promise.all([read(checkout, file), save(checkout, file, "x")])).map(({ status }) => status),
    ];
    expect(told).toEqual([file, 400, 400]);
  }
  const into = [
    "../made.txt",
    join(corvi.root(), "secret", "made.txt"),
    "leaks/made.txt",
    "leaks",
    ".git/hooks/x",
    "nowhere/x",
  ];
  for (const to of into) {
    const answers = [
      await create(checkout, to),
      await create(checkout, to, { kind: "folder" }),
      await move(checkout, "new.txt", to),
      await copy(checkout, "new.txt", to),
    ];
    // Only a link that is there already may be said to be in the way.
    for (const { status } of answers) expect([to, status]).toEqual([to, to === "leaks" ? 409 : 400]);
  }
  for (const file of ["../beta/README.md", "leaks/key.txt", ".git", "", "."]) {
    expect((await assess(checkout, file)).status).toBe(400);
    expect((await remove(checkout, file, "x")).status).toBe(400);
  }
  for (const dir of ["..", "../..", "/", "alpha", ".git"])
    expect([dir, (await api.get(`/api/files/list?${query(folder, { dir })}`)).status]).toEqual([dir, 400]);
  expect(await list(folder)).not.toContain("leak.txt");
  expect((await read(folder, "leak.txt")).status).toBe(400);
  expect(await readFile(secret, "utf8")).toBe("SECRET");
  expect(existsSync(join(corvi.root(), "secret", "made.txt"))).toBe(false);
  expect(existsSync(inCheckout("new.txt"))).toBe(true);
});

test("a link that leaves its folder can be deleted, as a link", async () => {
  for (const file of ["leak.txt", "leaks", "nowhere"]) {
    expect((await assessAndRemove(checkout, file)).status).toBe(200);
    expect(await lstat(inCheckout(file)).catch(() => undefined)).toBeUndefined();
  }
  expect(await readFile(join(corvi.root(), "secret", "key.txt"), "utf8")).toBe("SECRET");
});

test("a file or a folder is made with the folders on the way, and never over another", async () => {
  expect((await create(folder, "drafts/a/one.md", { content: "one" })).body).toEqual({
    file: "drafts/a/one.md",
  });
  expect((await create(folder, "drafts/empty.md")).status).toBe(200);
  expect(await readFile(inChange("drafts/empty.md"), "utf8")).toBe("");
  expect((await create(folder, "drafts/more", { kind: "folder" })).status).toBe(200);
  expect(await list(folder, "drafts")).toEqual(["drafts/a/", "drafts/more/", "drafts/empty.md"]);
  for (const kind of ["file", "folder"])
    expect((await create(folder, "drafts/a/one.md", { kind, content: "two" })).status).toBe(409);
  expect((await create(folder, "drafts/a/one.md/below.md")).status).toBe(400);
  expect((await create(folder, "")).status).toBe(400);
  expect(await readFile(inChange("drafts/a/one.md"), "utf8")).toBe("one");
  // Where git ignores it, the answer says so: the list will not show it.
  expect((await create(checkout, "out/made.js")).body).toEqual({ file: "out/made.js", ignored: true });
});

test("a move and a copy take a folder with all of it, and never write over anything", async () => {
  await corvi.write(`changes/${CHANGE}/tree/bin/run.sh`, "run");
  await chmod(inChange("tree/bin/run.sh"), 0o755);
  await symlink("bin/run.sh", inChange("tree/link"));
  expect((await copy(folder, "tree", "copied/tree")).status).toBe(200);
  expect((await stat(inChange("copied/tree/bin/run.sh"))).mode & 0o777).toBe(0o755);
  expect(await readlink(inChange("copied/tree/link"))).toBe("bin/run.sh");
  expect((await move(folder, "tree", "moved")).body).toEqual({ file: "moved" });
  expect(existsSync(inChange("tree"))).toBe(false);
  expect(await readFile(inChange("moved/link"), "utf8")).toBe("run");

  expect((await move(folder, "moved", "copied/tree")).status).toBe(409);
  expect((await copy(folder, "moved", "copied/tree")).status).toBe(409);
  expect((await move(folder, "moved", "moved/within")).status).toBe(400);
  expect((await copy(folder, "moved", "moved/within")).status).toBe(400);
  expect((await move(folder, "gone", "anywhere")).status).toBe(404);
  expect((await copy(folder, "gone", "anywhere")).status).toBe(404);
  expect(await readFile(inChange("moved/bin/run.sh"), "utf8")).toBe("run");
});

test("a link is not taken to where it would lead out", async () => {
  await corvi.write(`changes/${CHANGE}/links/deep/x`, "x");
  await symlink("../../notes/idea.md", inChange("links/deep/idea"));
  for (const act of [move, copy]) {
    expect((await act(folder, "links/deep", "deep")).status).toBe(400);
    expect(await readFile(inChange("links/deep/idea"), "utf8")).toBe("idea");
    expect(existsSync(inChange("deep"))).toBe(false);
  }
});

test("within a checkout a rename can be git's, and is then staged", async () => {
  expect((await move(checkout, "src/deep/inner.ts", "src/renamed.ts", { git: true })).status).toBe(200);
  expect(await git(inCheckout(), "status", "--porcelain", "src")).toBe(
    "R  src/deep/inner.ts -> src/renamed.ts",
  );
  expect((await move(checkout, "src/renamed.ts", "src/again.ts")).status).toBe(200);
  expect(await git(inCheckout(), "status", "--porcelain", "src/again.ts")).toBe("?? src/again.ts");
  // One git does not track, and a folder that is no repository.
  expect((await move(checkout, "new.txt", "newer.txt", { git: true })).status).toBe(400);
  expect((await move(folder, "drafts", "sketches", { git: true })).status).toBe(400);
});

test("files go between the places of one change, and to no other", async () => {
  await corvi.write(`changes/${CHANGE}/share/a.txt`, "shared");
  expect((await copy(folder, "share", "from-change", { toRoot: checkout })).status).toBe(200);
  expect(await readFile(inCheckout("from-change/a.txt"), "utf8")).toBe("shared");
  expect((await move(checkout, "from-change", "from-alpha", { toRoot: other })).status).toBe(200);
  expect(existsSync(inCheckout("from-change"))).toBe(false);
  expect(await readFile(inChange("beta", "from-alpha", "a.txt"), "utf8")).toBe("shared");
  expect((await api.post("/api/changes", { id: "FILES-2", state: "Ideation" })).status).toBe(201);
  for (const toRoot of [{ _tag: "change", change: "FILES-2" }, workspace, project, builtin])
    for (const act of [move, copy]) expect((await act(folder, "share", "x", { toRoot })).status).toBe(400);
});

test("a deletion says first what it would lose, and is refused when that is no longer so", async () => {
  await corvi.write(`changes/${CHANGE}/alpha/area/kept.txt`, "kept");
  await git(inCheckout(), "add", "area");
  await git(inCheckout(), "commit", "--quiet", "-m", "area");
  expect((await assess(checkout, "area")).body).toMatchObject({
    kind: "folder",
    files: 1,
    lost: [],
    lostCount: 0,
  });
  await corvi.write(`changes/${CHANGE}/alpha/area/kept.txt`, "edited");
  await corvi.write(`changes/${CHANGE}/alpha/area/fresh.txt`, "fresh");
  const asked = (await assess(checkout, "area")).body;
  expect(asked).toMatchObject({ file: "area", kind: "folder", files: 2, lostCount: 2 });
  expect(asked.lost).toEqual(
    expect.arrayContaining([
      { path: "area/kept.txt", reason: "modified" },
      { path: "area/fresh.txt", reason: "untracked" },
    ]),
  );
  await corvi.write(`changes/${CHANGE}/alpha/area/later.txt`, "later");
  expect((await remove(checkout, "area", asked.revision)).status).toBe(409);
  expect(existsSync(inCheckout("area/fresh.txt"))).toBe(true);
  expect((await api.delete(`/api/files?${query(checkout, { file: "area" })}`)).status).toBe(400);
  expect((await assessAndRemove(checkout, "area")).status).toBe(200);
  expect(existsSync(inCheckout("area"))).toBe(false);

  // Outside a repository all of it is lost, and only the first of it is named.
  await Promise.all(
    Array.from({ length: 25 }, (_, at) => corvi.write(`changes/${CHANGE}/many/${at}.txt`, "x")),
  );
  const many = (await assess(folder, "many")).body;
  expect(many).toMatchObject({ files: 25, lostCount: 25 });
  expect(many.lost).toHaveLength(20);
  expect(many.lost[0].reason).toBe("not-in-git");
});

test("a change's own records, shelves and checkouts are not touched from here", async () => {
  await corvi.write(`changes/${CHANGE}/shelves/one/a.txt`, "shelf");
  await symlink("change.json", inChange("record-link"));
  const record = await corvi.file("changes", CHANGE, "change.json");
  expect((await read(folder, "change.json")).body._tag).toBe("Text");
  for (const file of ["change.json", "record-link", "shelves/one/a.txt"])
    expect([file, (await save(folder, file, "{}")).status]).toEqual([file, 400]);
  for (const file of ["change.json", "record-link", "shelves", "alpha"]) {
    expect([file, (await move(folder, file, "elsewhere")).status]).toEqual([file, 400]);
    expect([file, (await assess(folder, file)).status]).toEqual([file, 400]);
  }
  for (const file of ["other.json", "shelves/two", "alpha/x.txt"]) {
    expect([file, (await create(folder, file)).status]).toEqual([file, 400]);
    expect([file, (await copy(folder, "PLAN.md", file)).status]).toEqual([file, 400]);
  }
  expect(await corvi.file("changes", CHANGE, "change.json")).toBe(record);
  // A repository someone put there is not deleted from here either.
  await mkdir(inChange("vendor", "own"), { recursive: true });
  await git(inChange("vendor", "own"), "init", "--quiet");
  expect((await assess(folder, "vendor")).status).toBe(400);
  await rm(inChange("vendor"), { recursive: true });
});

test("a project's folder follows the same rules, and its PROJECT.md stays where it is", async () => {
  expect(await list(project)).toContain("PROJECT.md");
  const { revision, text } = (await read(project, "PROJECT.md")).body;
  expect((await save(project, "PROJECT.md", `${text}\nMore.\n`, revision)).status).toBe(200);
  expect((await create(project, "ideas/one.md", { content: "one" })).status).toBe(200);
  expect(await all(project)).toContain("ideas/one.md");
  expect((await move(project, "PROJECT.md", "OTHER.md")).status).toBe(400);
  expect((await assess(project, "PROJECT.md")).status).toBe(400);
  expect((await read(project, "../../../secret/key.txt")).status).toBe(400);
  expect((await read({ ...project, project: "nothing" }, "PROJECT.md")).status).toBe(404);
  expect((await read({ ...project, project: "../../secret" }, "key.txt")).status).toBeOneOf([400, 404]);
});

/** Have git killed in a folder at every command with this word, for as long as `act` takes. */
const withGitKilledAt = async (word: string, path: string, act: () => Promise<void>): Promise<void> => {
  await standIn(
    corvi.root(),
    "git",
    `case "$PWD $*" in "${path} "*" ${word} "*) kill -9 $$ ;; esac
exec "${Bun.which("git")}" "$@"`,
  );
  try {
    await act();
  } finally {
    await rm(join(corvi.root(), "bin", "git"));
  }
};

test("when git does not answer, the files on disk are listed with why, and a deletion says it does not know", async () => {
  const { path } = (await api.get("/api/projects/notes?workspace=home")).body;
  await Bun.write(join(path, ".gitignore"), "private/\n");
  await Bun.write(join(path, "private/key.txt"), "key");
  await Bun.write(join(path, "seen.md"), "seen");
  await Bun.write(join(path, "ideas/two.md"), "two");
  const places: readonly (readonly [Root, string, readonly string[], string])[] = [
    [project, path, ["rev-parse", "ls-files"], "private"],
    // The folder out/ is ignored there, and was written by an earlier test.
    [checkout, inCheckout(), ["ls-files"], "out"],
  ];
  for (const [root, at, words, ignored] of places) {
    await corvi.write(join(at, ignored, "again.txt").slice(corvi.root().length + 1), "again");
    const listed = async (): Promise<readonly [boolean, boolean, string | undefined, string | undefined]> => {
      const one = await api.get(`/api/files/list?${query(root)}`);
      const every = await api.get(`/api/files/all?${query(root)}`);
      expect([one.status, every.status]).toEqual([200, 200]);
      return [
        one.body.entries.some((entry: { name: string }) => entry.name === ignored),
        every.body.files.includes(`${ignored}/again.txt`),
        one.body.problem,
        every.body.problem,
      ];
    };
    expect(await listed()).toEqual([false, false, undefined, undefined]);
    for (const word of words)
      await withGitKilledAt(word, at, async () => {
        const problem = expect.stringContaining("git");
        expect(await listed()).toEqual([true, true, problem, problem]);
      });
    expect(await listed()).toEqual([false, false, undefined, undefined]);
  }

  const known = (await assess(project, "seen.md")).body;
  expect(known.problem).toBeUndefined();
  let unknown = known;
  for (const word of ["rev-parse", "status"])
    await withGitKilledAt(word, path, async () => {
      unknown = (await assess(project, "seen.md")).body;
      expect(unknown).toMatchObject({
        lost: [{ path: "seen.md", reason: "unknown" }],
        lostCount: 1,
        problem: expect.stringContaining("git"),
      });
      // Who was told what git knows has not agreed to this.
      expect((await remove(project, "seen.md", known.revision)).status).toBe(409);
    });
  // Nor the other way around, once git answers.
  expect((await remove(project, "seen.md", unknown.revision)).status).toBe(409);
  expect(existsSync(join(path, "seen.md"))).toBe(true);

  // What does not need git goes on.
  await withGitKilledAt("rev-parse", path, async () => {
    const seen = (await read(project, "seen.md")).body;
    expect(seen.text).toBe("seen");
    expect((await save(project, "seen.md", "saved", seen.revision)).status).toBe(200);
    expect((await create(project, "made.md", { content: "made" })).status).toBe(200);
    expect((await move(project, "made.md", "moved.md")).status).toBe(200);
    const byGit = await move(project, "moved.md", "again.md", { git: true });
    expect(byGit.status).toBe(400);
    // It is git that did not answer, and not a folder without git.
    expect(byGit.body.error).toContain("rev-parse");
    expect(existsSync(join(path, "moved.md"))).toBe(true);
  });
  await withGitKilledAt("rev-parse", path, async () => {
    expect((await assessAndRemove(project, "ideas")).status).toBe(200);
    expect(existsSync(join(path, "ideas"))).toBe(false);
  });
});

// Root reads every folder.
test.skipIf(process.getuid?.() === 0)("a folder that cannot be read is named, and not left out", async () => {
  const { path } = (await api.get("/api/projects/notes?workspace=home")).body;
  await corvi.write(`changes/${CHANGE}/locked/a.txt`, "a");
  await Bun.write(join(path, "locked/a.txt"), "a");
  const problem = async (root: Root): Promise<string | undefined> =>
    (await api.get(`/api/files/all?${query(root)}`)).body.problem;
  const folders = [inChange("locked"), join(path, "locked")];
  try {
    for (const one of folders) await chmod(one, 0o000);
    expect(await problem(folder)).toContain("locked");
    await withGitKilledAt("rev-parse", path, async () => {
      const said = await problem(project);
      expect(said).toContain("rev-parse");
      expect(said).toContain("locked");
    });
  } finally {
    for (const one of folders) await chmod(one, 0o755);
  }
  expect(await problem(folder)).toBeUndefined();
});

test("a workspace's folder has the files copied in, and those made there", async () => {
  // What Corvi ships was copied in when the server first started.
  const copied = await list(workspace);
  expect(copied).toContain("plan.step.md");
  expect((await create(workspace, "prompts/brief.prompt.md", { content: "x" })).status).toBe(200);
  expect(await readFile(join(corvi.root(), "workspaces/home/prompts/brief.prompt.md"), "utf8")).toBe("x");
  expect(await list(workspace)).toEqual(["prompts/", ...copied]);
  // Before its first file it has no folder, and nothing is wrong with that.
  const [at, aside] = ["home", "aside"].map((name) => join(corvi.root(), "workspaces", name));
  await rename(at!, aside!);
  try {
    expect((await api.get(`/api/files/list?${query(workspace)}`)).body).toEqual({ entries: [] });
    expect((await api.get(`/api/files/all?${query(workspace)}`)).body).toEqual({
      files: [],
      truncated: false,
    });
  } finally {
    await rename(aside!, at!);
  }
  // A reference is written with a colon, so no path there has one.
  expect((await create(workspace, "prompts/a:b.prompt.md")).status).toBe(400);
  for (const id of ["nowhere", "../secret", ""])
    expect((await read({ ...workspace, workspace: id }, "key.txt")).status).toBeOneOf([400, 404]);
  // Another server has the files of a remote workspace.
  expect((await read({ ...workspace, workspace: "far" }, "x")).status).toBe(400);
});

test("what Corvi ships is one flat list that only reads", async () => {
  const names = await list(builtin);
  expect(names).toEqual(expect.arrayContaining(["pi-bare.harness.md", "plan.step.md"]));
  expect(await all(builtin)).toHaveLength(names.length);
  const { body } = await read(builtin, "plan.step.md");
  expect(body._tag).toBe("Text");
  const refused = [
    await save(builtin, "plan.step.md", "mine"),
    await create(builtin, "mine.step.md"),
    await move(builtin, "plan.step.md", "mine.step.md"),
    await copy(builtin, "plan.step.md", "mine.step.md"),
    await assess(builtin, "plan.step.md"),
  ];
  for (const { status } of refused) expect(status).toBe(400);
  expect(await textOf(builtin, "plan.step.md")).toBe(body.text);
  expect((await read(builtin, "nothing.step.md")).status).toBe(404);
  expect((await read(builtin, "../package.json")).status).toBeOneOf([400, 404]);
});

test("a request that names no place, or one that is not there, is refused", async () => {
  for (const of of [
    "",
    "root=",
    "root=disk",
    "root=change",
    `root=checkout&change=${CHANGE}`,
    "root=project&workspace=home",
  ])
    for (const route of ["list", "all"])
      expect((await api.get(`/api/files/${route}?${of}`)).status).toBe(400);
  expect((await api.get(`/api/files/read?${query(folder)}`)).status).toBe(400);
  expect((await read({ _tag: "change", change: "NOTHING" }, "PLAN.md")).status).toBe(404);
  expect((await read({ ...checkout, repo: join(corvi.root(), "secret") }, "key.txt")).status).toBe(400);
  expect((await read({ ...checkout, repo: "../secret" }, "key.txt")).status).toBe(400);
  for (const body of [
    {},
    { root: folder },
    { root: { _tag: "disk" }, file: "x" },
    { root: "change", file: "x" },
  ])
    expect((await api.post("/api/files/create", body)).status).toBe(400);
  expect((await api.put("/api/files/save", { root: folder, file: "PLAN.md" })).status).toBe(400);
});

test("a finished change's files are read and not changed", async () => {
  await corvi.write("changes/FILES-2/note.md", "note");
  const root: Root = { _tag: "change", change: "FILES-2" };
  expect((await api.post("/api/changes/FILES-2/cancel", {})).status).toBe(200);
  expect(await textOf(root, "note.md")).toBe("note");
  const refused = [
    await save(root, "note.md", "x"),
    await create(root, "more.md"),
    await move(root, "note.md", "x.md"),
    await copy(root, "note.md", "x.md"),
    await assess(root, "note.md"),
  ];
  for (const { status } of refused) expect(status).toBe(400);
});
