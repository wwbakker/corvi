import { readdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { Effect } from "effect";
import type { Shell, Workspace } from "../api/capabilities.ts";
import { changePairs } from "../../change/server/index.ts";

import { BadRequestError } from "@corvi/contracts/errors";
import { fs, shSoft } from "../../capabilities/effect/support.ts";
import { removeCloneAt } from "../../change/repositories-layer.ts";
import { file } from "../../capabilities/files.ts";
import type { Leftover } from "@corvi/contracts/integrations/leftovers";

/**
 * Directories in the changes root that no longer belong to a change, and their removal.
 *
 * Reads leftover directories through change-store helpers and runs subprocesses through Shell.
 * The removal checks protect directories that still contain a change record.
 */

/** A refusal of the taxonomy's 400. `Schema.TaggedError` populates `message` from the field, so
 * the response carries the sentence. */
const badRequest = (message: string): BadRequestError => new BadRequestError({ message });

/**
 * What a directory is to git: a worktree has `.git` as a file pointing back at its repository, a
 * clone has it as a directory. Deleting either loses something a build artifact does not.
 */
const gitKind = (path: string): Effect.Effect<"worktree" | "repository" | undefined> =>
  Effect.map(
    // No `.git` there is the usual case, not an error: what `.catch(() => null)` did.
    Effect.promise(() => stat(join(path, ".git")).catch(() => null)),
    (found) => (found ? (found.isDirectory() ? "repository" : "worktree") : undefined),
  );

/** The repository a worktree belongs to, read from the `gitdir:` line git leaves in it. */
const repositoryOf = (worktree: string): Effect.Effect<string | undefined> =>
  Effect.map(
    Effect.promise(() =>
      file(join(worktree, ".git"))
        .text()
        .catch(() => ""),
    ),
    (text) => {
      const gitdir = /^gitdir:\s*(.+)$/m.exec(text)?.[1]?.trim();
      // .../<repo>/.git/worktrees/<name> — the repository is what comes before /.git/.
      return gitdir?.split("/.git/worktrees/")[0];
    },
  );

/** Whether this directory is still a change's own: those are never leftovers. */
const isChangeDir = (path: string): Effect.Effect<boolean> =>
  Effect.promise(() => file(join(path, "change.json")).exists());

/** The active roots across every scope: where a leftover can be sitting. */
const activeRoots = (): string[] => [...new Set(changePairs().map(({ root }) => root))];

/** The directories in the active roots that hold no change record. A root that cannot be read has
 * none. */
const leftoverDirectories: Effect.Effect<{ name: string; path: string }[]> = Effect.gen(function* () {
  const perRoot = yield* Effect.forEach(
    activeRoots(),
    (root) =>
      Effect.gen(function* () {
        const entries = yield* Effect.promise(() => readdir(root, { withFileTypes: true }).catch(() => []));
        const directories = entries
          .filter((entry) => entry.isDirectory())
          .map(({ name }) => ({ name, path: join(root, name) }));
        return yield* Effect.filter(directories, ({ path }) => Effect.map(isChangeDir(path), (is) => !is), {
          concurrency: "unbounded",
        });
      }),
    { concurrency: "unbounded" },
  );
  return perRoot.flat();
});

/** Whether nothing is left behind. Measures nothing, unlike the list: `du` over a build directory
 * is slow, and the sidebar asks this often. */
export const hasNoLeftovers: Effect.Effect<boolean> = Effect.map(
  leftoverDirectories,
  (directories) => directories.length === 0,
);

export const listLeftovers: Effect.Effect<Leftover[], never, Shell | Workspace> = Effect.gen(function* () {
  const found = yield* Effect.forEach(
    yield* leftoverDirectories,
    ({ name, path }): Effect.Effect<Leftover, never, Shell | Workspace> =>
      Effect.gen(function* () {
        const [entries, du] = yield* Effect.all([
          Effect.promise(() => readdir(path, { withFileTypes: true }).catch(() => [])),
          shSoft(["du", "-sk", path]),
        ]);
        const inner = yield* Effect.forEach(
          entries,
          (e): Effect.Effect<Leftover["entries"][number]> =>
            e.isDirectory()
              ? Effect.map(gitKind(join(path, e.name)), (git) => ({ name: e.name, directory: true, git }))
              : Effect.succeed({ name: e.name, directory: false, git: undefined }),
          { concurrency: "unbounded" },
        );
        return { name, path, entries: inner, kilobytes: Number(du.stdout.split(/\s+/)[0] ?? 0) };
      }),
    { concurrency: "unbounded" },
  );
  return found.sort((a, b) => b.kilobytes - a.kilobytes);
});

/**
 * Delete one leftover directory. Refuses anything that is still a change, and anything outside
 * the scopes' changes roots: this removes a directory tree, so it checks what it is pointed at.
 * A name sitting in several roots at once is ambiguous — the page shows them as one name — and is
 * refused rather than guessed at. The Effect fails with a `BadRequestError` carrying a
 * human-readable message.
 */
export const removeLeftover = (name: string): Effect.Effect<void, BadRequestError, Shell | Workspace> =>
  Effect.gen(function* () {
    if (name === "" || name.includes("/") || name.startsWith(".")) {
      return yield* badRequest(`not a change directory: ${name}`);
    }
    // Which roots hold a directory by this name.
    const existing: string[] = [];
    for (const root of activeRoots()) {
      const path = join(root, name);
      if (yield* Effect.promise(() => stat(path).catch(() => null))) existing.push(path);
    }
    // A change's own directory is never a leftover.
    for (const path of existing) {
      if (yield* isChangeDir(path)) {
        return yield* badRequest(`${name} is an active change, not a leftover`);
      }
    }
    if (existing.length > 1) {
      return yield* badRequest(`${name} exists in ${existing.length} changes roots: not removing either`);
    }
    const path = existing[0];
    // Already gone: nothing left to remove.
    if (!path) return;

    const entries = yield* Effect.promise(() => readdir(path, { withFileTypes: true }).catch(() => []));
    // A clone inside it holds its commits itself: they go into the repository it came from
    // before anything is deleted, and a clone that cannot hand them over stops the removal.
    for (const entry of entries.filter((e) => e.isDirectory())) {
      const clone = join(path, entry.name);
      if ((yield* gitKind(clone)) !== "repository") continue;
      const source = yield* shSoft(["git", "config", "--local", "--get", "corvi.source"], clone);
      if (source.code !== 0 || source.stdout.trim() === "") continue;
      const returned = yield* removeCloneAt(clone).pipe(Effect.result);
      if (returned._tag === "Failure")
        return yield* badRequest(`${name}/${entry.name}: ${returned.failure.message}`);
    }
    // Worktrees inside it stay registered with their repositories after the directory goes, and
    // git then refuses to reuse the name until someone prunes. Ask them first, tidy up after.
    const repositories = yield* Effect.forEach(
      entries.filter((e) => e.isDirectory()),
      (e) =>
        Effect.gen(function* () {
          return (yield* gitKind(join(path, e.name))) === "worktree"
            ? yield* repositoryOf(join(path, e.name))
            : undefined;
        }),
      { concurrency: "unbounded" },
    );
    // Filesystem failures are defects, not domain errors — the directories we remove are ours,
    // so the raw rejection escapes as a defect.
    yield* fs(() => rm(path, { recursive: true, force: true }).then(() => undefined));
    for (const repository of new Set(repositories.filter(Boolean) as string[])) {
      yield* shSoft(["git", "worktree", "prune"], repository);
    }
  });
