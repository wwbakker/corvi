import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { copyFile, link, mkdir, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Effect } from "effect";
import type { Change } from "@corvi/changes/record";
import type { FileRootRef } from "@corvi/contracts/files";
import { testTempDir } from "@corvi/test-support/temp";
import { checkoutFor } from "../src/change/checkouts.ts";
import { provisionRepositories } from "../src/change/provisioning.ts";
import { createChange } from "../src/change/server/index.ts";
import { filesRoutes } from "../src/files/routes.ts";
import { movePath } from "../src/files/server/place.ts";
import {
  checkoutsOf,
  commitIn,
  gitRepo,
  routeFetchOf,
  runEffect,
  runSh,
  useOwnChangeRoot,
} from "./helpers.ts";

/**
 * Renames that change only the case of a name. On a case-insensitive file system (the macOS default)
 * the new name already answers as the file being renamed, which is no conflict; on a case-sensitive
 * one the two are different names. Which of the two the test folder is decides what runs here: CI
 * runs this file on Linux and on macOS.
 */
const probe = await testTempDir("case-probe");
await writeFile(join(probe, "probe"), "");
const insensitive = existsSync(join(probe, "PROBE"));
await rm(probe, { recursive: true, force: true });

let tmp: string;
let change: Change;
let repo: string;
let worktree: string;

const fetchRoute = routeFetchOf(filesRoutes);

beforeAll(async () => {
  tmp = await useOwnChangeRoot("file-case");
  repo = await gitRepo(tmp, "cased");
  change = await runEffect(
    createChange({ id: "PROJ-CASE", branch: "PROJ-CASE-work", checkouts: checkoutsOf([repo]) }),
  );
  await runEffect(provisionRepositories(change));
  worktree = (await runEffect(checkoutFor(change, repo)))!;
});

afterAll(async () => {
  await rm(tmp, { recursive: true, force: true });
});

const move = async (from: string, to: string, git = false): Promise<number> => {
  const root: FileRootRef = { _tag: "checkout", change: change.id, repo };
  const response = await fetchRoute("/api/files/move", {
    method: "POST",
    body: JSON.stringify({ root, from, to, ...(git ? { git } : {}) }),
    headers: { "content-type": "application/json" },
  });
  return response.status;
};

/** A folder of the checkout with these files in it, and what it lists now. */
const folderWith = async (name: string, ...files: readonly string[]): Promise<() => Promise<string[]>> => {
  const folder = join(worktree, name);
  await mkdir(folder, { recursive: true });
  for (const file of files) await writeFile(join(folder, file), `${file}\n`);
  return async () => (await readdir(folder)).sort();
};

test.skipIf(insensitive)("two hard links whose names differ only in case are two files", async () => {
  const listed = await folderWith("linked", "notes.md");
  await link(join(worktree, "linked", "notes.md"), join(worktree, "linked", "NOTES.md"));
  expect(await move("linked/notes.md", "linked/NOTES.md")).toBe(409);
  expect(await listed()).toEqual(["NOTES.md", "notes.md"]);
});

test("a file and a folder are renamed by case alone", async () => {
  const listed = await folderWith("plain", "notes.md");
  expect(await move("plain/notes.md", "plain/NOTES.md")).toBe(200);
  expect(await listed()).toEqual(["NOTES.md"]);
  expect(await Bun.file(join(worktree, "plain", "NOTES.md")).text()).toBe("notes.md\n");
  expect(await move("plain", "Plain")).toBe(200);
  expect(await readdir(worktree)).toContain("Plain");
  expect(await readdir(worktree)).not.toContain("plain");
  expect((await stat(join(worktree, "Plain", "NOTES.md"))).isFile()).toBe(true);
});

test("git mv by case alone stages the new name, and the disk has it", async () => {
  const listed = await folderWith("staged", "notes.md");
  await runSh(["git", "add", "staged"], worktree);
  await commitIn(worktree, "staged");
  expect(await move("staged/notes.md", "staged/NOTES.md", true)).toBe(200);
  expect(await listed()).toEqual(["NOTES.md"]);
  expect(await move("staged", "Staged", true)).toBe(200);
  expect(await readdir(worktree)).toContain("Staged");
  expect((await runSh(["git", "ls-files", "--", "Staged", "staged"], worktree)).stdout.trim()).toBe(
    "Staged/NOTES.md",
  );
});

test.skipIf(!insensitive)("another file there under the same letters is still a conflict", async () => {
  const listed = await folderWith("taken", "a.md", "b.md");
  expect(await move("taken/a.md", "taken/B.md")).toBe(409);
  expect(await listed()).toEqual(["a.md", "b.md"]);
});

test.skipIf(!insensitive)(
  "a rename by case that fails half-way puts the old name back, or says where the file is",
  async () => {
    const listed = await folderWith("broken", "notes.md");
    /** The rename's failure, when these of its renames on disk fail (the first is 1). */
    const failing = (...broken: readonly number[]): Promise<string> => {
      let done = 0;
      return runEffect(
        movePath(
          { _tag: "checkout", change: change.id, repo },
          { from: "broken/notes.md", to: "broken/NOTES.md" },
          {
            link,
            copyFile,
            rename: (from, to) =>
              broken.includes(++done) ? Promise.reject(new Error("disk trouble")) : rename(from, to),
          },
        ).pipe(
          Effect.map(() => "renamed"),
          Effect.catch((error) => Effect.succeed(error.message)),
        ),
      );
    };
    expect(await failing(2)).toBe("broken/notes.md: disk trouble");
    expect(await listed()).toEqual(["notes.md"]);
    const stranded = await failing(2, 3);
    const [left] = await listed();
    expect(left).toStartWith(".renaming-");
    expect(stranded).toContain(`it is now ${left}, in the same folder`);
  },
);
