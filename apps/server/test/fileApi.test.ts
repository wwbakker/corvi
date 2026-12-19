import { test, expect, beforeAll, afterAll } from "bun:test";
import {
  chmod,
  copyFile,
  link,
  lstat,
  mkdir,
  readlink,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { Effect } from "effect";
import { createChange } from "../src/change/server/index.ts";
import { readSidecar } from "../src/change/server/store.ts";
import { textRevision } from "../src/capabilities/files.ts";
import { checkoutFor } from "../src/change/checkouts.ts";
import { Bus, Changes } from "../src/integrations/api/capabilities.ts";
import { provisionRepositories } from "../src/change/provisioning.ts";
import { filesRoutes } from "../src/files/routes.ts";
import { relativeInside } from "../src/files/server/confine.ts";
import { movePath, type Renaming } from "../src/files/server/move.ts";
import { createPath } from "../src/files/server/place.ts";
import { levelOf, listAllFiles, saveFile, TEXT_LIMIT } from "../src/files/server/read.ts";
import { deletePath, LOST_LIMIT } from "../src/files/server/remove.ts";
import type { Change } from "@corvi/changes/record";
import {
  rootQuery,
  type DeletionAssessment,
  type FileContent,
  type FileList,
  type FilePlaced,
  type FileRootRef,
  type FileSaved,
  type TreeListing,
} from "@corvi/contracts/files";
import {
  checkoutsOf,
  commitIn,
  routeFetchOf,
  runEffect,
  runSh,
  useOwnChangeRoot,
  gitRepo,
} from "./helpers.ts";

/**
 * The file API over a change's two roots: a checkout's tree as git sees it, the change folder as
 * the disk has it without its checkouts, one file as text, image or neither, saving against the
 * revision it was read at, and making, moving and deleting — every path confined to its root. The
 * other root kinds and copy are `fileApiRoots.test.ts`.
 */
let tmp: string;
let change: Change;
let repo: string;
let worktree: string;

const fetchRoute = routeFetchOf(filesRoutes);

/** The change folder, or — with a repository — the change's checkout of it. */
const rootOf = (id: string, repository?: string | null): FileRootRef =>
  repository ? { _tag: "checkout", change: id, repo: repository } : { _tag: "change", change: id };

const get = (route: string, root: FileRootRef, query = "", method = "GET"): Promise<Response> =>
  fetchRoute(
    `/api/files${route ? `/${route}` : ""}?${rootQuery(root).toString()}${query ? `&${query}` : ""}`,
    {
      method,
    },
  );
const send = (route: string, method: string, body: object): Promise<Response> =>
  fetchRoute(`/api/files/${route}`, {
    method,
    body: JSON.stringify(body),
    headers: { "content-type": "application/json" },
  });

const tree = (dir = ""): Promise<Response> =>
  get("list", rootOf(change.id, repo), `dir=${encodeURIComponent(dir)}`);
const file = (name: string): Promise<Response> =>
  get("read", rootOf(change.id, repo), `file=${encodeURIComponent(name)}`);
const save = (name: string, text: string, baseRevision?: string): Promise<Response> =>
  send("save", "PUT", {
    root: rootOf(change.id, repo),
    file: name,
    text,
    ...(baseRevision === undefined ? {} : { baseRevision }),
  });

/** The effect as it runs for a change that is finished: the store reads it with a completion. */
const asFinished = <A, E>(effect: Effect.Effect<A, E, Changes | Bus>): Effect.Effect<A, E, Changes | Bus> =>
  Effect.gen(function* () {
    const changes = yield* Changes;
    return yield* effect.pipe(
      Effect.provideService(Changes, {
        ...changes,
        read: (id) =>
          Effect.map(changes.read(id), (found) =>
            found ? { ...found, completedAt: "2026-01-02T00:00:00Z" } : found,
          ),
      }),
    );
  });

beforeAll(async () => {
  tmp = await useOwnChangeRoot("review-files");
  repo = await gitRepo(tmp, "browse");
  change = await runEffect(
    createChange({ id: "PROJ-BROWSE", branch: "PROJ-BROWSE-work", checkouts: checkoutsOf([repo]) }),
  );
  await runEffect(provisionRepositories(change));
  worktree = (await runEffect(checkoutFor(change, repo)))!;
  await writeFile(join(worktree, ".gitignore"), "build/\n");
  await mkdir(join(worktree, "build"), { recursive: true });
  await writeFile(join(worktree, "build", "out.js"), "ignored\n");
  await mkdir(join(worktree, "src", "deep"), { recursive: true });
  await writeFile(join(worktree, "src", "main.ts"), "export const answer = 42;\n");
  await writeFile(join(worktree, "src", "deep", "notes.md"), "# Notes\n");
  // A one-pixel PNG: its signature and nothing a text decoder would take.
  await writeFile(
    join(worktree, "pixel.png"),
    Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
      "base64",
    ),
  );
  await writeFile(join(worktree, "blob.bin"), Buffer.from([0, 1, 2, 3, 255]));
  await writeFile(join(worktree, "huge.log"), "x".repeat(TEXT_LIMIT + 1));
  await writeFile(join(worktree, "run.sh"), "#!/bin/sh\necho hi\n");
  await chmod(join(worktree, "run.sh"), 0o755);
  await writeFile(join(tmp, "secret.txt"), "outside\n");
  await symlink(join(tmp, "secret.txt"), join(worktree, "escape.txt"));
  await runSh(["git", "add", "-A"], worktree);
});

afterAll(async () => {
  await rm(tmp, { recursive: true, force: true });
});

test("a level of the tree lists directories first, then files, from the files under it", () => {
  const files = ["a.md", "src/b.ts", "src/deep/c.ts", "src/a.ts", "z/y.txt"];
  expect(levelOf(files, "")).toEqual([
    { name: "src", path: "src", kind: "directory" },
    { name: "z", path: "z", kind: "directory" },
    { name: "a.md", path: "a.md", kind: "file" },
  ]);
  expect(levelOf(files, "src")).toEqual([
    { name: "deep", path: "src/deep", kind: "directory" },
    { name: "a.ts", path: "src/a.ts", kind: "file" },
    { name: "b.ts", path: "src/b.ts", kind: "file" },
  ]);
});

test("a page-supplied path is confined to the checkout", async () => {
  const run = (path: string): Promise<string> =>
    Effect.runPromise(
      relativeInside(path).pipe(Effect.catch((e) => Effect.succeed(`refused: ${e.message}`))),
    );
  expect(await run("")).toBe("");
  expect(await run("./src//main.ts")).toBe("src/main.ts");
  expect(await run("src/../README.md")).toBe("README.md");
  expect(await run("../outside")).toMatch(/^refused/);
  expect(await run("src/../../outside")).toMatch(/^refused/);
  expect(await run("/etc/passwd")).toMatch(/^refused/);
  expect(await run(".git/config")).toMatch(/^refused/);
});

test("the tree is what git shows: ignored files and .git are not in it", async () => {
  const root = (await (await tree()).json()) as TreeListing;
  const names = root.entries.map((entry) => `${entry.kind}:${entry.name}`);
  expect(names).toContain("directory:src");
  expect(names).toContain("file:pixel.png");
  expect(names).toContain("file:.gitignore");
  expect(names.some((name) => name.endsWith(":build") || name.endsWith(":.git"))).toBe(false);
  // Directories come before files.
  expect(root.entries.findIndex((e) => e.kind === "file")).toBeGreaterThan(
    root.entries.findIndex((e) => e.kind === "directory"),
  );
  const src = (await (await tree("src")).json()) as TreeListing;
  expect(src.entries).toEqual([
    { name: "deep", path: "src/deep", kind: "directory" },
    { name: "main.ts", path: "src/main.ts", kind: "file" },
  ]);
  expect((await tree("../")).status).toBe(400);
});

test("a file reads as text, an image, or what it is when it is neither", async () => {
  const text = (await (await file("src/main.ts")).json()) as FileContent;
  expect(text).toMatchObject({ _tag: "Text", text: "export const answer = 42;\n" });
  const image = (await (await file("pixel.png")).json()) as FileContent;
  expect(image).toMatchObject({ _tag: "Image", mime: "image/png" });
  expect(image._tag === "Image" && image.base64.startsWith("iVBORw0KGgo")).toBe(true);
  expect(await (await file("blob.bin")).json()).toEqual({ _tag: "Binary", bytes: 5 });
  expect(await (await file("huge.log")).json()).toEqual({
    _tag: "TooLarge",
    bytes: TEXT_LIMIT + 1,
    limit: TEXT_LIMIT,
  });
  expect((await file("no-such-file.txt")).status).toBe(404);
  expect((await file("src")).status).toBe(400);
});

test("nothing outside the checkout is read or written, through .. or a symlink", async () => {
  expect((await file("../secret.txt")).status).toBe(400);
  expect((await file(".git/HEAD")).status).toBe(400);
  const escaped = await file("escape.txt");
  expect(escaped.status).toBe(400);
  expect(((await escaped.json()) as { error: string }).error).toMatch(/outside its folder/);
  expect((await save("escape.txt", "overwritten\n")).status).toBe(400);
  expect(await Bun.file(join(tmp, "secret.txt")).text()).toBe("outside\n");
});

test("a save is based on the revision it read, and keeps the file's mode", async () => {
  const read = (await (await file("run.sh")).json()) as FileContent;
  if (read._tag !== "Text") throw new Error(`expected text, got ${read._tag}`);
  const saved = await save("run.sh", "#!/bin/sh\necho hello\n", read.revision);
  expect(saved.status).toBe(200);
  const { revision } = (await saved.json()) as FileSaved;
  expect(revision).not.toBe(read.revision);
  expect(await Bun.file(join(worktree, "run.sh")).text()).toBe("#!/bin/sh\necho hello\n");
  expect((await stat(join(worktree, "run.sh"))).mode & 0o777).toBe(0o755);

  // Someone else wrote it since: the stale save is refused and their text stays.
  await writeFile(join(worktree, "run.sh"), "#!/bin/sh\necho agent\n");
  const stale = await save("run.sh", "#!/bin/sh\necho mine\n", revision);
  expect(stale.status).toBe(409);
  expect(await Bun.file(join(worktree, "run.sh")).text()).toBe("#!/bin/sh\necho agent\n");
  // A deliberate overwrite carries no base revision.
  expect((await save("run.sh", "#!/bin/sh\necho mine\n")).status).toBe(200);

  // The browser edits files; it does not make them.
  expect((await save("new-file.txt", "hello\n")).status).toBe(404);
});

test("a finished change's files are read-only", async () => {
  const outcome = await runEffect(
    asFinished(saveFile(rootOf(change.id, repo), { file: "run.sh", text: "x" })).pipe(
      Effect.map(() => "saved"),
      Effect.catch((error) => Effect.succeed(error.message)),
    ),
  );
  expect(outcome).toMatch(/finished/);
});

test("without a repository, the tree is the change's own folder, without its checkouts", async () => {
  const folder = (await (await get("list", rootOf(change.id))).json()) as TreeListing;
  const names = folder.entries.map((entry) => `${entry.kind}:${entry.name}`);
  expect(names).toContain("file:change.json");
  // The checkout is browsed under its repository, through git, not here.
  expect(names.some((name) => name.endsWith(":browse"))).toBe(false);

  // The plan reads and saves like any text file, on the plan route's own revision.
  await writeFile(join(worktree, "..", "PLAN.md"), "# Plan\n");
  const plan = (await (await get("read", rootOf(change.id), `file=PLAN.md`)).json()) as FileContent;
  if (plan._tag !== "Text") throw new Error(`expected text, got ${plan._tag}`);
  const saved = await send("save", "PUT", {
    root: rootOf(change.id),
    file: "PLAN.md",
    text: "# Plan\n\nEdited in the browser.\n",
    baseRevision: plan.revision,
  });
  expect(saved.status).toBe(200);
  const stored = await runEffect(readSidecar(change.id, "PLAN.md"));
  expect(stored).toBe("# Plan\n\nEdited in the browser.\n");
  expect(textRevision(stored)).toBe(((await saved.json()) as FileSaved).revision);

  // The change's record is the store's: readable here, never written from here.
  expect((await get("read", rootOf(change.id), `file=change.json`)).status).toBe(200);
  const record = (await (await get("read", rootOf(change.id), `file=change.json`)).json()) as FileContent;
  const refused = await send("save", "PUT", { root: rootOf(change.id), file: "change.json", text: "{}" });
  expect(refused.status).toBe(400);
  expect(record._tag).toBe("Text");

  // Confined like a checkout.
  expect((await get("read", rootOf(change.id), `file=${encodeURIComponent("../secret.txt")}`)).status).toBe(
    400,
  );
});

test("the change folder does not reach into its checkouts, nor list a link that leaves it", async () => {
  // The checkout is browsed under its repository: from the change folder it is fenced off, its
  // ignored files included.
  expect((await get("list", rootOf(change.id), `dir=browse`)).status).toBe(400);
  expect(
    (await get("read", rootOf(change.id), `file=${encodeURIComponent("browse/build/out.js")}`)).status,
  ).toBe(400);

  // An in-place checkout leaves a link to the repository in the change folder: it is not listed,
  // and nothing is read through it.
  const original = await gitRepo(tmp, "in-place");
  const inPlace = await runEffect(
    createChange({
      id: "PROJ-IN-PLACE",
      branch: "PROJ-IN-PLACE-work",
      checkouts: checkoutsOf([original], [original]),
    }),
  );
  await runEffect(provisionRepositories(inPlace));
  const folder = (await (await get("list", rootOf(inPlace.id))).json()) as TreeListing;
  expect(folder.entries.map((entry) => entry.name)).not.toContain("in-place");
  expect((await get("list", rootOf(inPlace.id), `dir=in-place`)).status).toBe(400);
  // Under its repository it is browsable as ever.
  const checkout = await get("list", rootOf(inPlace.id, original));
  expect(checkout.status).toBe(200);
});

test("a link to the change's record is as read-only as the record", async () => {
  const folder = join(worktree, "..");
  const before = await Bun.file(join(folder, "change.json")).text();
  await mkdir(join(folder, "notes"), { recursive: true });
  await symlink(join(folder, "change.json"), join(folder, "notes", "alias.txt"));
  const refused = await send("save", "PUT", { root: rootOf(change.id), file: "notes/alias.txt", text: "{}" });
  expect(refused.status).toBe(400);
  expect(((await refused.json()) as { error: string }).error).toMatch(/own record/);
  expect(await Bun.file(join(folder, "change.json")).text()).toBe(before);
});

test("odd requests are refused for what they are, never answered with something else", async () => {
  // A link inside the checkout into its .git.
  await symlink(join(worktree, ".git"), join(worktree, "git-link")).catch(() => undefined);
  expect((await file("git-link")).status).toBe(400);
  // Absolute paths, through the routes.
  expect((await tree("/etc")).status).toBe(400);
  expect((await file("/etc/passwd")).status).toBe(400);
  // A file is not a folder to list.
  expect((await get("list", rootOf(change.id), `dir=change.json`)).status).toBe(400);
  // A repository this change does not have.
  expect((await get("list", rootOf(change.id, "/nowhere"))).status).toBe(400);
  // Not UTF-8, though there is no NUL in it: binary, and not written over.
  await writeFile(join(worktree, "latin1.txt"), Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]));
  expect(await (await file("latin1.txt")).json()).toEqual({ _tag: "Binary", bytes: 5 });
  expect((await save("latin1.txt", "café\n")).status).toBe(400);
  expect((await save("pixel.png", "not a picture")).status).toBe(400);
});

/** In the checkout, or — with `null` — in the change folder. */
const create = (name: string, root: string | null = repo): Promise<Response> =>
  send("create", "POST", { root: rootOf(change.id, root), file: name });
const move = (from: string, to: string, root: string | null = repo): Promise<Response> =>
  send("move", "POST", { root: rootOf(change.id, root), from, to });
const exists = (path: string): Promise<boolean> =>
  lstat(path).then(
    () => true,
    () => false,
  );

test("quick open lists every file of a root: git's list in a checkout, the disk's in the change folder", async () => {
  const checkout = (await (await get("all", rootOf(change.id, repo))).json()) as FileList;
  expect(checkout.truncated).toBe(false);
  expect(checkout.files).toContain("src/deep/notes.md");
  expect(checkout.files).toContain("pixel.png");
  expect(checkout.files.some((path) => path.startsWith("build/"))).toBe(false);
  expect(checkout.files.some((path) => path.startsWith(".git/"))).toBe(false);

  const folder = join(worktree, "..");
  await mkdir(join(folder, "notes", "deeper"), { recursive: true });
  await writeFile(join(folder, "notes", "deeper", "idea.md"), "idea\n");
  // A link back up does not walk forever.
  await symlink(folder, join(folder, "notes", "loop")).catch(() => undefined);
  const own = (await (await get("all", rootOf(change.id))).json()) as FileList;
  expect(own.files).toContain("change.json");
  expect(own.files).toContain("notes/deeper/idea.md");
  // The checkout is fenced off from the change folder, its files included.
  expect(own.files.some((path) => path.startsWith("browse/"))).toBe(false);
});

test("a new file is made empty, with its folders, and never over one that is there", async () => {
  const made = await create("src/fresh/new.ts");
  expect(made.status).toBe(200);
  expect(((await made.json()) as FilePlaced).file).toBe("src/fresh/new.ts");
  expect(await Bun.file(join(worktree, "src", "fresh", "new.ts")).text()).toBe("");
  // It is a file git would show, so the tree lists it.
  const level = (await (await tree("src/fresh")).json()) as TreeListing;
  expect(level.entries.map((entry) => entry.name)).toEqual(["new.ts"]);

  // Something already there, file or link, is a conflict and is left alone.
  expect((await create("src/main.ts")).status).toBe(409);
  expect(await Bun.file(join(worktree, "src", "main.ts")).text()).toBe("export const answer = 42;\n");
  expect((await create("escape.txt")).status).toBe(409);

  // Confined like a save: climbing out, absolute, .git, through a link that leaves, into a file.
  expect((await create("../outside.txt")).status).toBe(400);
  expect((await create("/tmp/outside.txt")).status).toBe(400);
  expect((await create(".git/hooks/pre-commit")).status).toBe(400);
  await symlink(tmp, join(worktree, "away")).catch(() => undefined);
  expect((await create("away/planted.txt")).status).toBe(400);
  expect(await exists(join(tmp, "planted.txt"))).toBe(false);
  expect((await create("run.sh/inside")).status).toBe(400);
  expect((await create("")).status).toBe(400);

  // The change folder: not among its records, and not inside a checkout.
  expect((await create("record.json", null)).status).toBe(400);
  expect((await create("browse/planted.txt", null)).status).toBe(400);
  expect(await exists(join(worktree, "planted.txt"))).toBe(false);
  expect((await create("notes/todo.md", null)).status).toBe(200);
  expect(await exists(join(worktree, "..", "notes", "todo.md"))).toBe(true);
});

test("a file is renamed within its root, never over another, and only a file", async () => {
  await writeFile(join(worktree, "src", "old-name.ts"), "export {};\n");
  await chmod(join(worktree, "src", "old-name.ts"), 0o755);
  const moved = await move("src/old-name.ts", "lib/new-name.ts");
  expect(moved.status).toBe(200);
  expect(((await moved.json()) as FilePlaced).file).toBe("lib/new-name.ts");
  expect(await exists(join(worktree, "src", "old-name.ts"))).toBe(false);
  expect(await Bun.file(join(worktree, "lib", "new-name.ts")).text()).toBe("export {};\n");
  expect((await stat(join(worktree, "lib", "new-name.ts"))).mode & 0o777).toBe(0o755);

  // Never over a file that is there: both stay as they were.
  expect((await move("lib/new-name.ts", "src/main.ts")).status).toBe(409);
  expect(await Bun.file(join(worktree, "src", "main.ts")).text()).toBe("export const answer = 42;\n");
  expect(await exists(join(worktree, "lib", "new-name.ts"))).toBe(true);

  // A link is renamed as the link, still pointing where it did.
  await symlink("main.ts", join(worktree, "src", "alias.ts"));
  expect((await move("src/alias.ts", "src/alias2.ts")).status).toBe(200);
  expect(await readlink(join(worktree, "src", "alias2.ts"))).toBe("main.ts");

  // Not out of the root, not a missing file.
  expect((await move("lib/new-name.ts", "../stolen.ts")).status).toBe(400);
  expect((await move("lib/new-name.ts", "away/stolen.ts")).status).toBe(400);
  expect((await move("nothing.ts", "something.ts")).status).toBe(404);

  // The change's records are not renamed, nor is anything renamed onto their names.
  expect((await move("change.json", "renamed.json", null)).status).toBe(400);
  // Not even onto itself: a record is refused before anything else is considered.
  expect((await move("change.json", "change.json", null)).status).toBe(400);
  expect((await move("nothing.ts", "nothing.ts")).status).toBe(404);
  expect((await move("notes/todo.md", "plan.json", null)).status).toBe(400);
  expect((await move("notes/todo.md", "notes/done.md", null)).status).toBe(200);
});

/** A rename where hard-linking goes as `hardLink` says: the new path, or the error's tag. */
const moveLinking = (from: string, to: string, hardLink: Renaming["link"]): Promise<string> =>
  runEffect(
    movePath(rootOf(change.id, repo), { from, to }, { link: hardLink, rename, copyFile }).pipe(
      Effect.map((placed) => placed.file),
      Effect.catch((error) => Effect.succeed(error._tag)),
    ),
  );
const errno = (code: string): Error => Object.assign(new Error(`${code}: link`), { code });

test.each(["EPERM", "ENOTSUP", "EOPNOTSUPP", "EXDEV", "EMLINK"])(
  "where the file system cannot hard-link (%s), a file is still renamed as it is",
  async (code) => {
    const folder = join(worktree, "unlinkable", code);
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, "old.sh"), "echo hi\n");
    await chmod(join(folder, "old.sh"), 0o755);
    await symlink("new.sh", join(folder, "old-alias"));
    const cannot: Renaming["link"] = () => Promise.reject(errno(code));

    const inside = `unlinkable/${code}`;
    expect(await moveLinking(`${inside}/old.sh`, `${inside}/new.sh`, cannot)).toBe(`${inside}/new.sh`);
    expect(await exists(join(folder, "old.sh"))).toBe(false);
    expect(await Bun.file(join(folder, "new.sh")).text()).toBe("echo hi\n");
    expect((await stat(join(folder, "new.sh"))).mode & 0o777).toBe(0o755);

    expect(await moveLinking(`${inside}/old-alias`, `${inside}/alias`, cannot)).toBe(`${inside}/alias`);
    expect(await exists(join(folder, "old-alias"))).toBe(false);
    expect(await readlink(join(folder, "alias"))).toBe("new.sh");
  },
);

test("without hard links, a name taken since it was first checked is still not written over", async () => {
  const source = join(worktree, "raced-from.txt");
  const target = join(worktree, "raced-to.txt");
  await writeFile(source, "mine\n");
  const takenMeanwhile: Renaming["link"] = async () => {
    await writeFile(target, "theirs\n");
    throw errno("EPERM");
  };
  expect(await moveLinking("raced-from.txt", "raced-to.txt", takenMeanwhile)).toBe("ConflictError");
  expect(await Bun.file(source).text()).toBe("mine\n");
  expect(await Bun.file(target).text()).toBe("theirs\n");
});

test("a hard link that fails for another reason fails the rename, and moves nothing", async () => {
  await writeFile(join(worktree, "stays.txt"), "mine\n");
  const broken: Renaming["link"] = () => Promise.reject(errno("EIO"));
  expect(await moveLinking("stays.txt", "gone.txt", broken)).toBe("InternalError");
  expect(await Bun.file(join(worktree, "stays.txt")).text()).toBe("mine\n");
  expect(await exists(join(worktree, "gone.txt"))).toBe(false);
});

// Root may remove anything, so nothing would fail.
test.skipIf(process.getuid?.() === 0)(
  "a file whose old name cannot be removed keeps only that name, and moves once it can",
  async () => {
    const locked = join(worktree, "locked-source");
    await mkdir(locked);
    await writeFile(join(locked, "mine.txt"), "mine\n");
    await chmod(locked, 0o555);
    try {
      expect((await move("locked-source/mine.txt", "moved/away/mine.txt")).status).toBe(400);
      expect(await Bun.file(join(locked, "mine.txt")).text()).toBe("mine\n");
      // Neither the new name nor the folders made for it stay.
      expect(await exists(join(worktree, "moved"))).toBe(false);
    } finally {
      await chmod(locked, 0o755);
    }
    expect((await move("locked-source/mine.txt", "moved/away/mine.txt")).status).toBe(200);
    expect(await exists(join(locked, "mine.txt"))).toBe(false);
  },
);

test("an old name that is gone once the new one is linked leaves the file under the new name", async () => {
  await writeFile(join(worktree, "vanishing.txt"), "mine\n");
  const thenGone: Renaming["link"] = async (existing, created) => {
    await link(existing, created);
    await rm(existing);
  };
  expect(await moveLinking("vanishing.txt", "kept.txt", thenGone)).toBe("kept.txt");
  expect(await Bun.file(join(worktree, "kept.txt")).text()).toBe("mine\n");
});

test("a finished change makes and renames nothing", async () => {
  const outcome = (effect: ReturnType<typeof createPath>): Promise<string> =>
    runEffect(
      asFinished(effect).pipe(
        Effect.map(() => "done"),
        Effect.catch((error) => Effect.succeed(error.message)),
      ),
    );
  expect(await outcome(createPath(rootOf(change.id, repo), { file: "late.ts" }))).toMatch(/finished/);
  expect(
    await outcome(
      movePath(
        rootOf(change.id, repo),
        { from: "src/main.ts", to: "src/late.ts" },
        { link, rename, copyFile },
      ),
    ),
  ).toMatch(/finished/);
  expect(await exists(join(worktree, "late.ts"))).toBe(false);
  expect(await exists(join(worktree, "src", "main.ts"))).toBe(true);
});

test("quick open's list stops at its limit and says it was cut, in both roots", async () => {
  const checkout = await runEffect(listAllFiles(rootOf(change.id, repo), 2));
  expect(checkout.files.length).toBe(2);
  expect(checkout.truncated).toBe(true);
  const own = await runEffect(listAllFiles(rootOf(change.id), 1));
  expect(own.files.length).toBe(1);
  expect(own.truncated).toBe(true);
  const whole = await runEffect(listAllFiles(rootOf(change.id), 10_000));
  expect(whole.truncated).toBe(false);
});

test("a folder is made empty, renamed with what is in it, never into itself or over something", async () => {
  expect(
    (await send("create", "POST", { root: rootOf(change.id, repo), file: "assets/icons", kind: "folder" }))
      .status,
  ).toBe(200);
  expect((await stat(join(worktree, "assets", "icons"))).isDirectory()).toBe(true);
  expect(
    (await send("create", "POST", { root: rootOf(change.id, repo), file: "assets/icons", kind: "folder" }))
      .status,
  ).toBe(409);
  expect(
    (await send("create", "POST", { root: rootOf(change.id, repo), file: "../outside", kind: "folder" }))
      .status,
  ).toBe(400);

  await mkdir(join(worktree, "pkg", "inner"), { recursive: true });
  await writeFile(join(worktree, "pkg", "inner", "a.ts"), "a\n");
  expect((await move("pkg", "pkg/inner/pkg")).status).toBe(400);
  expect((await move("pkg", "src")).status).toBe(409);
  const moved = await move("pkg", "modules/pkg");
  expect(moved.status).toBe(200);
  expect(await Bun.file(join(worktree, "modules", "pkg", "inner", "a.ts")).text()).toBe("a\n");
  expect(await exists(join(worktree, "pkg"))).toBe(false);

  // From the change folder, a folder that holds a checkout stays where it is: here the checkout is
  // at the top, so the change folder itself would be the one — and that is never renamed.
  expect((await move("", "elsewhere", null)).status).toBe(400);
  expect((await move("browse", "renamed-checkout", null)).status).toBe(400);
});

test("in a checkout a rename can be git mv, staged, and the answer says when git ignores the new path", async () => {
  await writeFile(join(worktree, "tracked.ts"), "tracked\n");
  await runSh(["git", "add", "tracked.ts"], worktree);
  await commitIn(worktree, "tracked");
  const moved = await send("move", "POST", {
    root: rootOf(change.id, repo),
    from: "tracked.ts",
    to: "lib/tracked.ts",
    git: true,
  });
  expect(moved.status).toBe(200);
  const staged = (
    await runSh(
      ["git", "diff", "--cached", "--name-status", "-M", "--", "tracked.ts", "lib/tracked.ts"],
      worktree,
    )
  ).stdout;
  expect(staged).toMatch(/^R\d*\ttracked\.ts\tlib\/tracked\.ts$/m);

  // git refuses a file it does not track, in its own words; nothing moves.
  await writeFile(join(worktree, "loose.ts"), "loose\n");
  const refused = await send("move", "POST", {
    root: rootOf(change.id, repo),
    from: "loose.ts",
    to: "loose2.ts",
    git: true,
  });
  expect(refused.status).toBe(400);
  expect(((await refused.json()) as { error: string }).error).toMatch(/not under version control/);
  expect(await exists(join(worktree, "loose.ts"))).toBe(true);
  // Refused on its way into new folders, it takes them back, but not one that has something in it.
  await mkdir(join(worktree, "kept"), { recursive: true });
  await writeFile(join(worktree, "kept", "there.md"), "there\n");
  for (const to of ["fresh/deeper/loose.ts", "kept/new/loose.ts"]) {
    const deeper = await send("move", "POST", {
      root: rootOf(change.id, repo),
      from: "loose.ts",
      to,
      git: true,
    });
    expect([to, deeper.status]).toEqual([to, 400]);
  }
  expect(await exists(join(worktree, "fresh"))).toBe(false);
  expect(await exists(join(worktree, "kept", "new"))).toBe(false);
  expect(await exists(join(worktree, "kept", "there.md"))).toBe(true);
  // Not in the change folder, which is no repository.
  expect(
    (
      await send("move", "POST", {
        root: rootOf(change.id),
        from: "notes/done.md",
        to: "notes/x.md",
        git: true,
      })
    ).status,
  ).toBe(400);

  // A new file where git ignores it is made, and said to be ignored; elsewhere it is not.
  const ignored = (await (await create("build/fresh.js")).json()) as FilePlaced;
  expect(ignored).toEqual({ file: "build/fresh.js", ignored: true });
  expect((await (await create("visible.ts")).json()) as FilePlaced).toEqual({ file: "visible.ts" });
});

test("from the change folder, a folder holding one of the change's checkouts is not moved or deleted", async () => {
  const nestedRepo = await gitRepo(tmp, "nested");
  const nested = await runEffect(
    createChange({ id: "PROJ-NESTED", branch: "PROJ-NESTED-work", checkouts: checkoutsOf([nestedRepo]) }),
  );
  await runEffect(provisionRepositories(nested));
  // The checkout really lives at `deep/inner` of the change folder; its usual place links there.
  const where = (await runEffect(checkoutFor(nested, nestedRepo)))!;
  const folder = join(where, "..");
  await mkdir(join(folder, "deep"), { recursive: true });
  await rename(where, join(folder, "deep", "inner"));
  await symlink(join(folder, "deep", "inner"), where);

  const refused = await send("move", "POST", { root: rootOf(nested.id), from: "deep", to: "shallow" });
  expect(refused.status).toBe(400);
  expect(((await refused.json()) as { error: string }).error).toMatch(/holds the checkout deep\/inner/);
  const kept = await assess("deep", null, nested.id);
  expect(kept.status).toBe(400);
  expect(await errorOf(kept)).toMatch(/holds the checkout deep\/inner/);
  expect(await exists(join(folder, "deep", "inner"))).toBe(true);
});

const assess = (name: string, root: string | null = repo, id: string = change.id): Promise<Response> =>
  get("deletion", rootOf(id, root), `file=${encodeURIComponent(name)}`);
const assessed = async (name: string, root: string | null = repo): Promise<DeletionAssessment> => {
  const answer = await assess(name, root);
  expect(answer.status).toBe(200);
  return (await answer.json()) as DeletionAssessment;
};
const remove = (name: string, revision: string, root: string | null = repo): Promise<Response> =>
  get("", rootOf(change.id, root), `file=${encodeURIComponent(name)}&revision=${revision}`, "DELETE");
const errorOf = async (response: Response): Promise<string> =>
  ((await response.json()) as { error: string }).error;

test("a folder of a checkout is deleted after saying what git cannot bring back, ignored files included", async () => {
  const folder = join(worktree, "doomed");
  await mkdir(join(folder, "build"), { recursive: true });
  await writeFile(join(folder, "clean.ts"), "clean\n");
  await writeFile(join(folder, "edited.ts"), "before\n");
  await runSh(["git", "add", "doomed"], worktree);
  await commitIn(worktree, "doomed");

  const clean = await assessed("doomed/clean.ts");
  expect(clean).toMatchObject({ file: "doomed/clean.ts", kind: "file", files: 1, lost: [], lostCount: 0 });

  await writeFile(join(folder, "edited.ts"), "after, unstaged\n");
  await writeFile(join(folder, "loose.ts"), "untracked\n");
  await writeFile(join(folder, "build", "out.js"), "ignored\n");
  await symlink(join(tmp, "secret.txt"), join(folder, "out-of-here"));
  const asked = await assessed("doomed");
  expect(asked).toMatchObject({
    file: "doomed",
    kind: "folder",
    files: 5,
    lost: [
      { path: "doomed/build/", reason: "ignored" },
      { path: "doomed/edited.ts", reason: "modified" },
      { path: "doomed/loose.ts", reason: "untracked" },
      { path: "doomed/out-of-here", reason: "untracked" },
    ],
    lostCount: 4,
  });

  // A build writing into the ignored folder is not a reason to ask again.
  await writeFile(join(folder, "build", "more.js"), "ignored\n");
  expect((await assessed("doomed")).revision).toBe(asked.revision);
  // Work that came after the question is: nothing is deleted on the old answer.
  await writeFile(join(folder, "loose.ts"), "untracked, and longer now\n");
  const stale = await remove("doomed", asked.revision);
  expect(stale.status).toBe(409);
  expect(await errorOf(stale)).toMatch(/nothing was deleted/);
  expect(await exists(join(folder, "clean.ts"))).toBe(true);

  expect((await remove("doomed", (await assessed("doomed")).revision)).status).toBe(200);
  expect(await exists(folder)).toBe(false);
  // The link went, not what it pointed at; and git was not told, so the tracked files show as deleted.
  expect(await Bun.file(join(tmp, "secret.txt")).text()).toBe("outside\n");
  const { stdout } = await runSh(["git", "status", "--porcelain=v2", "--", "doomed"], worktree);
  expect(stdout.match(/^1 \.D /gm)?.length).toBe(2);
  expect((await assess("doomed")).status).toBe(404);
});

test("a save that comes after its file was deleted does not bring it back", async () => {
  await writeFile(join(worktree, "brief.ts"), "brief\n");
  const read = (await (await file("brief.ts")).json()) as FileContent;
  if (read._tag !== "Text") throw new Error(`expected text, got ${read._tag}`);
  expect((await remove("brief.ts", (await assessed("brief.ts")).revision)).status).toBe(200);
  expect((await save("brief.ts", "late\n", read.revision)).status).toBe(404);
  expect(await exists(join(worktree, "brief.ts"))).toBe(false);
});

test("in the change folder everything deleted is lost, and only the first of it is named", async () => {
  const folder = join(worktree, "..", "scratch");
  await mkdir(folder, { recursive: true });
  for (let n = 0; n <= LOST_LIMIT; n++) await writeFile(join(folder, `${n}.md`), "x\n");
  const asked = await assessed("scratch", null);
  expect(asked.files).toBe(LOST_LIMIT + 1);
  expect(asked.lostCount).toBe(LOST_LIMIT + 1);
  expect(asked.lost.length).toBe(LOST_LIMIT);
  expect(asked.lost.every(({ reason }) => reason === "not-in-git")).toBe(true);
  // A file that was not named counts as much as one that was.
  for (let n = 0; n <= LOST_LIMIT; n++) await writeFile(join(folder, `${n}.md`), `changed ${n}\n`);
  expect((await remove("scratch", asked.revision, null)).status).toBe(409);
  expect((await remove("scratch", (await assessed("scratch", null)).revision, null)).status).toBe(200);
  expect(await exists(folder)).toBe(false);
});

test("what is not the browser's to delete is refused, and the shelves and checkout links are not moved", async () => {
  const folder = join(worktree, "..");
  await mkdir(join(folder, "shelves", "browse"), { recursive: true });
  await mkdir(join(folder, "aliases"), { recursive: true });
  await symlink(join(folder, "change.json"), join(folder, "aliases", "record.txt"));
  await symlink(worktree, join(folder, "aliases", "checkout"));
  await mkdir(join(worktree, "vendor", "own", ".git"), { recursive: true });
  const refusals: readonly (readonly [string, string | null, RegExp])[] = [
    [".", repo, /folder itself/],
    ["../secret.txt", repo, /not a path inside/],
    [".git", repo, /not browsable/],
    ["vendor", repo, /vendor\/own is a repository of its own/],
    ["vendor/own", repo, /vendor\/own is a repository of its own/],
    ["change.json", null, /own record/],
    ["aliases/record.txt", null, /own record/],
    ["aliases/checkout", null, /aliases\/checkout links to a repository/],
    ["aliases", null, /aliases\/checkout links to a repository/],
    ["browse", null, /it is a checkout/],
    ["browse/src", null, /it is a checkout/],
    ["shelves", null, /Shelves list/],
    ["shelves/browse", null, /Shelves list/],
  ];
  for (const [name, root, why] of refusals) {
    const asked = await assess(name, root);
    expect([name, asked.status]).toEqual([name, 400]);
    expect(await errorOf(asked)).toMatch(why);
    expect([name, (await remove(name, "any", root)).status]).toEqual([name, 400]);
  }
  // Nor is it moved, and nothing is moved or made in among the shelves.
  for (const name of ["shelves", "shelves/browse", "aliases/checkout"])
    expect([name, (await move(name, "moved", null)).status]).toEqual([name, 400]);
  await writeFile(join(folder, "stray.md"), "stray\n");
  for (const to of ["shelves/stray.md", "shelves/browse/stray.md"])
    expect([to, (await move("stray.md", to, null)).status]).toEqual([to, 400]);
  expect((await create("shelves/stray.md", null)).status).toBe(400);
  expect(await exists(join(folder, "shelves", "stray.md"))).toBe(false);
  expect(await exists(join(folder, "stray.md"))).toBe(true);
  expect(await exists(join(folder, "moved"))).toBe(false);
  // A checkout's own folder of that name is just a folder.
  await mkdir(join(worktree, "shelves"), { recursive: true });
  await writeFile(join(worktree, "shelves", "a.ts"), "a\n");
  expect((await move("shelves", "racks")).status).toBe(200);

  expect(await exists(join(worktree, "vendor", "own", ".git"))).toBe(true);
  expect(await exists(join(folder, "shelves", "browse"))).toBe(true);
  expect(await exists(join(folder, "aliases", "checkout"))).toBe(true);

  // Never without the revision of an assessment.
  expect(
    (await get("", rootOf(change.id, repo), `file=${encodeURIComponent("run.sh")}`, "DELETE")).status,
  ).toBe(400);
  expect(await exists(join(worktree, "run.sh"))).toBe(true);
});

test("in the change folder one file is deleted, and a link that leaves it goes as a link", async () => {
  const folder = join(worktree, "..");
  await writeFile(join(folder, "idea.md"), "idea\n");
  await symlink(join(tmp, "secret.txt"), join(folder, "elsewhere"));
  for (const name of ["idea.md", "elsewhere"]) {
    const asked = await assessed(name, null);
    expect(asked.lost).toEqual([{ path: name, reason: "not-in-git" }]);
    expect((await remove(name, asked.revision, null)).status).toBe(200);
    expect(await exists(join(folder, name))).toBe(false);
  }
  expect(await Bun.file(join(tmp, "secret.txt")).text()).toBe("outside\n");
});

// Root may remove anything, so nothing would fail.
test.skipIf(process.getuid?.() === 0)("a delete that fails part-way says so, and is announced", async () => {
  const locked = join(worktree, "partly", "locked");
  await mkdir(locked, { recursive: true });
  await writeFile(join(locked, "kept.ts"), "kept\n");
  const { revision } = await assessed("partly");
  await chmod(locked, 0o555);
  const announced: string[] = [];
  try {
    const outcome = await runEffect(
      Effect.gen(function* () {
        const bus = yield* Bus;
        return yield* deletePath(rootOf(change.id, repo), { file: "partly", revision }).pipe(
          Effect.provideService(Bus, {
            ...bus,
            announce: (topic) => Effect.sync(() => void announced.push(topic)),
          }),
          Effect.map(() => "deleted"),
          Effect.catch((error) => Effect.succeed(error.message)),
        );
      }),
    );
    expect(outcome).toMatch(/^partly/);
    expect(announced).toEqual(["changes"]);
    expect(await exists(join(locked, "kept.ts"))).toBe(true);
  } finally {
    await chmod(locked, 0o755);
  }
});

test("a finished change deletes nothing", async () => {
  const { revision } = await assessed("run.sh");
  const outcome = await runEffect(
    asFinished(deletePath(rootOf(change.id, repo), { file: "run.sh", revision })).pipe(
      Effect.map(() => "deleted"),
      Effect.catch((error) => Effect.succeed(error.message)),
    ),
  );
  expect(outcome).toMatch(/finished/);
  expect(await exists(join(worktree, "run.sh"))).toBe(true);
});
