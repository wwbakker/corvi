import { expect, test } from "bun:test";
import { mkdir, rm, truncate, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Effect } from "effect";

import type { ProjectHistoryDto } from "@corvi/contracts/projects";

import { repositoriesOverShell } from "../src/change/repositories-layer.ts";
import {
  isDue,
  LONGEST_MS,
  lookAtProject,
  MAX_NEW_FILE_BYTES,
  messageFor,
  pendingAfter,
  projectHistory,
  QUIET_MS,
} from "../src/projects/server/history.ts";
import { projectFrom } from "../src/projects/server/store.ts";
import { runSh, testTempDir } from "./helpers.ts";

/** When Corvi commits a project's files, and what it says when it does not. The clock is the test's:
 * each look is given its time. The git rules themselves are `packages/repositories`' own tests. */

test("files are committed once quiet for a minute, or ten minutes after the first difference", () => {
  const first = pendingAfter(undefined, "a", 0);
  if (first === undefined) throw new Error("a difference is pending");
  expect(isDue(first, QUIET_MS - 1)).toBe(false);
  expect(isDue(first, QUIET_MS)).toBe(true);
  // A new edit starts the minute again, not the ten.
  const edited = pendingAfter(first, "b", QUIET_MS - 1);
  if (edited === undefined) throw new Error("still pending");
  expect(isDue(edited, QUIET_MS)).toBe(false);
  expect(isDue({ ...edited, since: LONGEST_MS }, LONGEST_MS)).toBe(true);
  expect(pendingAfter(edited, "", 5)).toBeUndefined();
});

test("a commit names its file, or how many and which", () => {
  expect(messageFor([{ path: "a.md" }])).toBe("Update a.md");
  expect(messageFor([{ path: "a.md" }, { path: "b.md" }])).toBe("Update 2 files\n\na.md\nb.md");
  const many = Array.from({ length: 25 }, (_, index) => ({ path: `${index}.md` }));
  expect(messageFor(many)).toEndWith("19.md\nand 5 more");
});

const withFolder = async (
  body: (folder: string, look: (now: number) => Promise<boolean>) => Promise<void>,
): Promise<void> => {
  const root = await testTempDir("project-history");
  const folder = join(root, "notes");
  try {
    await mkdir(folder);
    await writeFile(join(folder, "PROJECT.md"), "---\ntitle: Notes\n---\n");
    await body(folder, (now) =>
      Effect.runPromise(lookAtProject(folder, now).pipe(Effect.provide(repositoriesOverShell))),
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
};

const historyOf = (folder: string): Promise<ProjectHistoryDto> =>
  Effect.runPromise(projectHistory(projectFrom("work", "notes", folder, "")));

test("a folder made by hand gets a repository, and its files a commit once they are quiet", () =>
  withFolder(async (folder, look) => {
    expect(await look(0)).toBe(true);
    expect(await historyOf(folder)).toEqual({ uncommitted: 1 });
    // An edit of the same size: the time says it changed.
    await writeFile(join(folder, "PROJECT.md"), "---\ntitle: Noted\n---\n");
    await utimes(join(folder, "PROJECT.md"), 1, 1);
    expect(await look(QUIET_MS)).toBe(true);
    expect((await historyOf(folder)).uncommitted).toBe(1);
    expect(await look(QUIET_MS * 2)).toBe(true);
    expect(await historyOf(folder)).toMatchObject({
      uncommitted: 0,
      latest: { subject: "Update PROJECT.md" },
    });
    // Nothing new is nothing to tell a page.
    expect(await look(QUIET_MS * 3)).toBe(false);
  }));

test("what stops a commit is said, and goes once it is solved", () =>
  withFolder(async (folder, look) => {
    await look(0);
    await writeFile(join(folder, "film.mov"), "");
    await truncate(join(folder, "film.mov"), MAX_NEW_FILE_BYTES + 1);
    await look(1);
    await look(1 + QUIET_MS);
    const stopped = await historyOf(folder);
    expect(stopped.latest).toBeUndefined();
    expect(stopped.problem).toContain("film.mov (50 MB)");
    await writeFile(join(folder, ".gitignore"), "*.mov\n");
    await look(2 + QUIET_MS);
    await look(2 + QUIET_MS * 2);
    const solved = await historyOf(folder);
    expect(solved.problem).toBeUndefined();
    expect(solved.latest?.subject).toBe("Update 2 files");
  }));

test("a project inside another repository keeps its own history when its .git is gone", () =>
  withFolder(async (folder, look) => {
    const around = join(folder, "..");
    await runSh(["git", "init", "--quiet"], around);
    await look(0);
    await look(QUIET_MS);
    await rm(join(folder, ".git"), { recursive: true });
    await look(QUIET_MS * 2);
    await look(QUIET_MS * 3);
    expect((await historyOf(folder)).latest?.subject).toBe("Update PROJECT.md");
    expect((await runSh(["git", "status", "--porcelain"], around)).stdout).toContain("notes/");
  }));
