import { test, expect, beforeAll, afterAll } from "bun:test";
import { chmod, mkdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Effect } from "effect";
import { createChange } from "../src/change/server/index.ts";
import { readSidecar } from "../src/change/server/store.ts";
import { textRevision } from "../src/capabilities/files.ts";
import { checkoutFor } from "../src/change/checkouts.ts";
import { dispatchIntegrationRoute } from "../src/integrations/index.ts";
import { provisionRepositories } from "../src/change/provisioning.ts";
import { levelOf, relativeInside, saveFile, TEXT_LIMIT } from "../src/integrations/review/files.ts";
import type { Change } from "@corvi/changes/record";
import type { FileContent, FileSaved, TreeListing } from "@corvi/contracts/integrations/review";
import { checkoutsOf, runEffect, runSh, useOwnChangeRoot, gitRepo } from "./helpers.ts";

/**
 * The review tab's file browser over the extension's routes: a checkout's tree as git sees it,
 * one file as text, image or neither, and saving text against the revision it was read at —
 * every path confined to the change's checkout.
 */
let tmp: string;
let change: Change;
let repo: string;
let worktree: string;

const ext = async (path: string, method = "GET", body?: unknown): Promise<Response> => {
  const response = dispatchIntegrationRoute(
    new Request(`http://localhost/api/ext/review/${path}`, {
      method,
      ...(body === undefined
        ? {}
        : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }),
    }),
  );
  if (!response) throw new Error(`no route: ${method} ${path}`);
  return response;
};

const tree = (dir = ""): Promise<Response> =>
  ext(`changes/${change.id}/tree?path=${encodeURIComponent(repo)}&dir=${encodeURIComponent(dir)}`);
const file = (name: string): Promise<Response> =>
  ext(`changes/${change.id}/file?path=${encodeURIComponent(repo)}&file=${encodeURIComponent(name)}`);
const save = (name: string, text: string, baseRevision?: string): Promise<Response> =>
  ext(`changes/${change.id}/file`, "PUT", {
    path: repo,
    file: name,
    text,
    ...(baseRevision === undefined ? {} : { baseRevision }),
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
    saveFile(
      { ...change, completedAt: "2026-01-02T00:00:00Z" },
      { kind: "repository", repo },
      { file: "run.sh", text: "x" },
    ).pipe(
      Effect.map(() => "saved"),
      Effect.catch((error) => Effect.succeed(error.message)),
    ),
  );
  expect(outcome).toMatch(/finished/);
});

test("without a repository, the tree is the change's own folder, without its checkouts", async () => {
  const folder = (await (await ext(`changes/${change.id}/tree?dir=`)).json()) as TreeListing;
  const names = folder.entries.map((entry) => `${entry.kind}:${entry.name}`);
  expect(names).toContain("file:change.json");
  // The checkout is browsed under its repository, through git, not here.
  expect(names.some((name) => name.endsWith(":browse"))).toBe(false);

  // The plan reads and saves like any text file, on the plan route's own revision.
  await writeFile(join(worktree, "..", "PLAN.md"), "# Plan\n");
  const plan = (await (await ext(`changes/${change.id}/file?file=PLAN.md`)).json()) as FileContent;
  if (plan._tag !== "Text") throw new Error(`expected text, got ${plan._tag}`);
  const saved = await ext(`changes/${change.id}/file`, "PUT", {
    file: "PLAN.md",
    text: "# Plan\n\nEdited in the browser.\n",
    baseRevision: plan.revision,
  });
  expect(saved.status).toBe(200);
  const stored = await runEffect(readSidecar(change.id, "PLAN.md"));
  expect(stored).toBe("# Plan\n\nEdited in the browser.\n");
  expect(textRevision(stored)).toBe(((await saved.json()) as FileSaved).revision);

  // The change's record is the store's: readable here, never written from here.
  expect((await ext(`changes/${change.id}/file?file=change.json`)).status).toBe(200);
  const record = (await (await ext(`changes/${change.id}/file?file=change.json`)).json()) as FileContent;
  const refused = await ext(`changes/${change.id}/file`, "PUT", { file: "change.json", text: "{}" });
  expect(refused.status).toBe(400);
  expect(record._tag).toBe("Text");

  // Confined like a checkout.
  expect((await ext(`changes/${change.id}/file?file=${encodeURIComponent("../secret.txt")}`)).status).toBe(
    400,
  );
});

test("the change folder does not reach into its checkouts, nor list a link that leaves it", async () => {
  // The checkout is browsed under its repository: from the change folder it is fenced off, its
  // ignored files included.
  expect((await ext(`changes/${change.id}/tree?dir=browse`)).status).toBe(400);
  expect(
    (await ext(`changes/${change.id}/file?file=${encodeURIComponent("browse/build/out.js")}`)).status,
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
  const folder = (await (await ext(`changes/${inPlace.id}/tree?dir=`)).json()) as TreeListing;
  expect(folder.entries.map((entry) => entry.name)).not.toContain("in-place");
  expect((await ext(`changes/${inPlace.id}/tree?dir=in-place`)).status).toBe(400);
  // Under its repository it is browsable as ever.
  const checkout = await ext(`changes/${inPlace.id}/tree?dir=&path=${encodeURIComponent(original)}`);
  expect(checkout.status).toBe(200);
});

test("a link to the change's record is as read-only as the record", async () => {
  const folder = join(worktree, "..");
  const before = await Bun.file(join(folder, "change.json")).text();
  await mkdir(join(folder, "notes"), { recursive: true });
  await symlink(join(folder, "change.json"), join(folder, "notes", "alias.txt"));
  const refused = await ext(`changes/${change.id}/file`, "PUT", { file: "notes/alias.txt", text: "{}" });
  expect(refused.status).toBe(400);
  expect(((await refused.json()) as { error: string }).error).toMatch(/own record/);
  expect(await Bun.file(join(folder, "change.json")).text()).toBe(before);
});

test("odd requests are refused for what they are, never answered with something else", async () => {
  // A link inside the checkout into its .git.
  await symlink(join(worktree, ".git"), join(worktree, "git-link")).catch(() => undefined);
  expect((await file("git-link")).status).toBe(400);
  // Absolute paths, through the routes.
  expect(
    (
      await ext(
        `changes/${change.id}/tree?dir=${encodeURIComponent("/etc")}&path=${encodeURIComponent(repo)}`,
      )
    ).status,
  ).toBe(400);
  expect((await file("/etc/passwd")).status).toBe(400);
  // A file is not a folder to list.
  expect((await ext(`changes/${change.id}/tree?dir=change.json`)).status).toBe(400);
  // A repository this change does not have.
  expect((await ext(`changes/${change.id}/tree?dir=&path=${encodeURIComponent("/nowhere")}`)).status).toBe(
    400,
  );
  // Not UTF-8, though there is no NUL in it: binary, and not written over.
  await writeFile(join(worktree, "latin1.txt"), Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]));
  expect(await (await file("latin1.txt")).json()).toEqual({ _tag: "Binary", bytes: 5 });
  expect((await save("latin1.txt", "café\n")).status).toBe(400);
  expect((await save("pixel.png", "not a picture")).status).toBe(400);
});
