import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync } from "node:fs";
import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Effect, Layer } from "effect";

import { AbsolutePath } from "@corvi/contracts/paths";
import { Repositories, layer as repositoriesLayer } from "../src/repositories.ts";
import { layer as commandLayer } from "../src/node/command.ts";
import { layer as gitLayer } from "../src/node/git.ts";
import { Fixture, git, runScoped, sandboxLayer } from "./sandbox.ts";

const EFFECT_TIMEOUT_MS = 30_000;
const TEST_TIMEOUT_MS = 90_000;

const nodeLayer: Layer.Layer<Repositories> = repositoriesLayer.pipe(
  Layer.provide(gitLayer.pipe(Layer.provide(commandLayer))),
);

const withRepositories = <A, E>(program: Effect.Effect<A, E, Fixture | Repositories>): Promise<A> =>
  runScoped(program, Layer.merge(sandboxLayer, nodeLayer), EFFECT_TIMEOUT_MS);

const commit = async (dir: string, file: string, message: string): Promise<string> => {
  await writeFile(join(dir, file), `${message}\n`);
  git(dir, "add", ".");
  git(dir, "commit", "-m", message);
  return git(dir, "rev-parse", "HEAD");
};

/** A repository with no remote at all, as a project that was never pushed anywhere is. */
const localOnlyRepo = async (tmp: string, name: string): Promise<string> => {
  const dir = join(tmp, name);
  execFileSync("git", ["init", "-b", "main", dir]);
  await commit(dir, "a.txt", "init");
  return dir;
};

test(
  "a clone is a whole repository: its own objects, the source's remotes and settings, the change's branch from the base",
  () =>
    withRepositories(
      Effect.gen(function* () {
        const { tmp, repo } = yield* Fixture;
        const repositories = yield* Repositories;
        git(repo, "config", "user.name", "Somebody Local");
        git(repo, "config", "core.hooksPath", ".hooks");
        // A key with no value, which git reads as true.
        yield* Effect.promise(() => appendFile(join(repo, ".git", "config"), "[custom]\n\tflag\n"));
        yield* Effect.promise(() => appendFile(join(repo, ".git", "info", "exclude"), "scratch/\n"));
        const directory = join(tmp, "change", "repo");

        const made = yield* repositories.provisionClone({
          source: AbsolutePath.make(repo),
          directory: AbsolutePath.make(directory),
          branch: "my-change",
          createMissing: true,
        });

        expect(made).toBe("created");
        // A repository of its own: `.git` is a directory, and no object is borrowed.
        expect(lstatSync(join(directory, ".git")).isDirectory()).toBe(true);
        expect(existsSync(join(directory, ".git", "objects", "info", "alternates"))).toBe(false);
        expect(git(directory, "rev-parse", "--abbrev-ref", "HEAD")).toBe("my-change");
        expect(git(directory, "rev-parse", "HEAD")).toBe(git(repo, "rev-parse", "origin/main"));
        expect(git(directory, "status", "--porcelain")).toBe("");
        expect(existsSync(join(directory, "a.txt"))).toBe(true);
        // The source's remote under its own name, with the refs the source had; the source beside it.
        expect(git(directory, "remote").split("\n").sort()).toEqual(["origin", "source"]);
        expect(git(directory, "remote", "get-url", "origin")).toBe("/nonexistent/repo");
        expect(git(directory, "remote", "get-url", "source")).toBe(repo);
        expect(git(directory, "symbolic-ref", "--short", "refs/remotes/origin/HEAD")).toBe("origin/main");
        expect(git(directory, "rev-parse", "origin/feature")).toBe(git(repo, "rev-parse", "origin/feature"));
        // The change's branch is new: nothing upstream until it is pushed, and no copy of `main`.
        expect(git(directory, "branch", "--format=%(refname:short)|%(upstream:short)")).toBe("my-change|");
        // Who commits, where the hooks are and what is excluded come along; the source's path too.
        expect(git(directory, "config", "--local", "user.name")).toBe("Somebody Local");
        expect(git(directory, "config", "--local", "--bool", "custom.flag")).toBe("true");
        expect(git(directory, "config", "--local", "core.hooksPath")).toBe(".hooks");
        expect(git(directory, "config", "--local", "corvi.source")).toBe(repo);
        const exclude = yield* Effect.promise(() =>
          readFile(join(directory, ".git", "info", "exclude"), "utf8"),
        );
        expect(exclude).toContain("scratch/");

        // Asked again, the clone that is there is left exactly as it is.
        yield* Effect.promise(() => writeFile(join(directory, "work.txt"), "in progress\n"));
        const again = yield* repositories.provisionClone({
          source: AbsolutePath.make(repo),
          directory: AbsolutePath.make(directory),
          branch: "my-change",
          createMissing: true,
        });
        expect(again).toBe("existing");
        expect(existsSync(join(directory, "work.txt"))).toBe(true);
      }),
    ),
  TEST_TIMEOUT_MS,
);

test(
  "a clone attaches a branch the source has, unpushed commits included, and tracks one only a remote has",
  () =>
    withRepositories(
      Effect.gen(function* () {
        const { tmp, repo } = yield* Fixture;
        const repositories = yield* Repositories;
        git(repo, "switch", "--quiet", "--create", "wip");
        const unpushed = yield* Effect.promise(() => commit(repo, "wip.txt", "never pushed"));
        git(repo, "switch", "--quiet", "main");

        const local = join(tmp, "one", "repo");
        yield* repositories.provisionClone({
          source: AbsolutePath.make(repo),
          directory: AbsolutePath.make(local),
          branch: "wip",
          createMissing: true,
        });
        expect(git(local, "rev-parse", "--abbrev-ref", "HEAD")).toBe("wip");
        expect(git(local, "rev-parse", "HEAD")).toBe(unpushed);

        const remoteOnly = join(tmp, "two", "repo");
        yield* repositories.provisionClone({
          source: AbsolutePath.make(repo),
          directory: AbsolutePath.make(remoteOnly),
          branch: "origin/feature",
          createMissing: false,
        });
        expect(git(remoteOnly, "branch", "--format=%(refname:short)|%(upstream:short)")).toBe(
          "feature|origin/feature",
        );

        // A branch that exists nowhere is refused before anything is made.
        const nowhere = join(tmp, "three", "repo");
        const refused = yield* repositories
          .provisionClone({
            source: AbsolutePath.make(repo),
            directory: AbsolutePath.make(nowhere),
            branch: "no-such-branch",
            createMissing: false,
          })
          .pipe(Effect.result);
        expect(refused._tag).toBe("Failure");
        expect(existsSync(nowhere)).toBe(false);
      }),
    ),
  TEST_TIMEOUT_MS,
);

test(
  "a clone of a repository with no remote has that repository as its origin",
  () =>
    withRepositories(
      Effect.gen(function* () {
        const { tmp } = yield* Fixture;
        const repositories = yield* Repositories;
        const source = yield* Effect.promise(() => localOnlyRepo(tmp, "local-only"));
        const directory = join(tmp, "change", "local-only");

        yield* repositories.provisionClone({
          source: AbsolutePath.make(source),
          directory: AbsolutePath.make(directory),
          branch: "my-change",
          base: "main",
          createMissing: true,
        });

        expect(git(directory, "remote")).toBe("origin");
        expect(git(directory, "remote", "get-url", "origin")).toBe(source);
        expect(git(directory, "rev-parse", "HEAD")).toBe(git(source, "rev-parse", "main"));
        // The base the checkout's work is measured against is the source's own `main`.
        expect(yield* repositories.defaultBranch(AbsolutePath.make(directory))).toBe("origin/main");
      }),
    ),
  TEST_TIMEOUT_MS,
);

test(
  "removing a clone puts its commits into the source first, beside a branch that cannot take them",
  () =>
    withRepositories(
      Effect.gen(function* () {
        const { tmp, repo } = yield* Fixture;
        const repositories = yield* Repositories;
        const directory = join(tmp, "change", "repo");
        yield* repositories.provisionClone({
          source: AbsolutePath.make(repo),
          directory: AbsolutePath.make(directory),
          branch: "my-change",
          createMissing: true,
        });
        const mine = yield* Effect.promise(() => commit(directory, "mine.txt", "the change's work"));
        // A second branch made in the clone, and one the source has moved on its own since.
        git(directory, "switch", "--quiet", "--create", "side");
        const side = yield* Effect.promise(() => commit(directory, "side.txt", "a side branch"));
        git(repo, "branch", "side", "main");
        git(repo, "switch", "--quiet", "side");
        yield* Effect.promise(() => commit(repo, "theirs.txt", "the source's own commit"));
        git(repo, "switch", "--quiet", "main");
        const theirs = git(repo, "rev-parse", "side");
        // And one the source only took further: the clone's commit is already in it.
        git(directory, "branch", "behind", "origin/main");
        git(repo, "branch", "behind", theirs);
        git(directory, "switch", "--quiet", "my-change");
        // The clone fetched since it was made: the remote's `main` is further on there.
        git(directory, "update-ref", "refs/remotes/origin/main", mine);

        const returned = yield* repositories.removeClone({ clone: AbsolutePath.make(directory) });

        expect(existsSync(directory)).toBe(false);
        expect(git(repo, "rev-parse", "my-change")).toBe(mine);
        expect(git(repo, "rev-parse", "side")).toBe(theirs);
        const kept = returned.find((entry) => entry.branch === "side")?.as ?? "";
        expect(kept).toBe(`corvi-kept/side-${side.slice(0, 8)}`);
        expect(git(repo, "rev-parse", kept)).toBe(side);
        expect(returned).toContainEqual({ branch: "my-change", as: "my-change" });
        // Nothing of the clone's was missing there, so nothing is kept beside it.
        expect(returned).toContainEqual({ branch: "behind", as: "behind" });
        expect(git(repo, "rev-parse", "behind")).toBe(theirs);
        expect(git(repo, "branch", "--list", "corvi-kept/behind-*")).toBe("");
        expect(git(repo, "rev-parse", "origin/main")).toBe(mine);
      }),
    ),
  TEST_TIMEOUT_MS,
);

test(
  "only a clone Corvi made is removed: never a worktree, a repository of the user's, or a folder inside one",
  () =>
    withRepositories(
      Effect.gen(function* () {
        const { tmp, repo, makeRepo } = yield* Fixture;
        const repositories = yield* Repositories;
        const refused = (path: string): Effect.Effect<string, never, never> =>
          repositories.removeClone({ clone: AbsolutePath.make(path) }).pipe(
            Effect.match({
              onFailure: (error) => (error._tag === "CheckoutError" ? error.message : error._tag),
              onSuccess: () => "removed",
            }),
          );

        // A repository nobody cloned through Corvi.
        const other = yield* Effect.promise(() => makeRepo("other"));
        expect(yield* refused(other)).toBe("not a clone Corvi made");
        expect(existsSync(join(other, "a.txt"))).toBe(true);

        // A folder inside a clone is inside a repository Corvi made, and is still not one.
        const directory = join(tmp, "change", "repo");
        yield* repositories.provisionClone({
          source: AbsolutePath.make(repo),
          directory: AbsolutePath.make(directory),
          branch: "my-change",
          createMissing: true,
        });
        yield* Effect.promise(() => mkdir(join(directory, "inner"), { recursive: true }));
        expect(yield* refused(join(directory, "inner"))).toBe("not the top of a repository");
        expect(existsSync(join(directory, "a.txt"))).toBe(true);
        // Refused before anything was done for it: the source was not handed the clone's branch.
        expect(git(repo, "branch", "--list", "my-change")).toBe("");

        // A linked worktree of a clone shares the clone's settings, and is a worktree.
        const linked = join(tmp, "linked");
        git(directory, "worktree", "add", "--quiet", "-b", "linked", linked);
        expect(yield* refused(linked)).toBe("a linked worktree, not a clone");
        expect(existsSync(join(linked, "a.txt"))).toBe(true);
        expect(git(repo, "branch", "--list", "my-change", "linked")).toBe("");

        // A clone whose source is gone has nowhere to put its commits.
        git(directory, "config", "--local", "corvi.source", join(tmp, "moved-away"));
        expect(yield* refused(directory)).toContain("is gone");
        expect(existsSync(join(directory, "a.txt"))).toBe(true);
      }),
    ),
  TEST_TIMEOUT_MS,
);

test(
  "a ref named as the source has it is read in a clone under the clone's name for it",
  () =>
    withRepositories(
      Effect.gen(function* () {
        const { tmp, repo } = yield* Fixture;
        const repositories = yield* Repositories;
        const refIn = (directory: string, ref: string): Effect.Effect<string, unknown> =>
          repositories.checkoutRef({ directory: AbsolutePath.make(directory), ref });
        git(repo, "branch", "release", "main");
        const directory = join(tmp, "change", "repo");
        yield* repositories.provisionClone({
          source: AbsolutePath.make(repo),
          directory: AbsolutePath.make(directory),
          branch: "my-change",
          base: "release",
          createMissing: true,
        });

        // A remote's branch reads the same in both; the source's own branch is under `source`.
        expect(yield* refIn(directory, "origin/main")).toBe("origin/main");
        expect(yield* refIn(directory, "release")).toBe("source/release");
        expect(yield* refIn(directory, "my-change")).toBe("my-change");
        // What is nowhere is answered as it was asked, for git to refuse.
        expect(yield* refIn(directory, "no-such")).toBe("no-such");
        // A repository that is no clone has no other name for anything.
        expect(yield* refIn(repo, "feature")).toBe("feature");

        // The source's branch moved on: the clone's copy follows when it is fetched, from disk.
        git(repo, "switch", "--quiet", "release");
        const moved = yield* Effect.promise(() => commit(repo, "release.txt", "a release commit"));
        git(repo, "switch", "--quiet", "main");
        expect(git(directory, "rev-parse", "source/release")).not.toBe(moved);
        yield* repositories.fetchCloneSource(AbsolutePath.make(directory));
        expect(git(directory, "rev-parse", "source/release")).toBe(moved);
        expect(
          yield* repositories.fastForwardBranch({
            directory: AbsolutePath.make(directory),
            to: yield* refIn(directory, "release"),
          }),
        ).toEqual({ _tag: "Advanced", to: "source/release" });
        expect(git(directory, "rev-parse", "HEAD")).toBe(moved);

        // A source with no remote is the clone's `origin`: its branches are there.
        const local = yield* Effect.promise(() => localOnlyRepo(tmp, "local-ref"));
        const localClone = join(tmp, "change", "local-ref");
        yield* repositories.provisionClone({
          source: AbsolutePath.make(local),
          directory: AbsolutePath.make(localClone),
          branch: "my-change",
          base: "main",
          createMissing: true,
        });
        expect(yield* refIn(localClone, "main")).toBe("origin/main");
        // Nothing to do, and nothing wrong: `origin` is the source, fetched as any remote is.
        yield* repositories.fetchCloneSource(AbsolutePath.make(localClone));
      }),
    ),
  TEST_TIMEOUT_MS,
);

test(
  "a push from a clone goes to the real remote, not to the repository it was cloned from",
  () =>
    withRepositories(
      Effect.gen(function* () {
        const { tmp } = yield* Fixture;
        const repositories = yield* Repositories;
        // A source repository with a remote that exists: a bare one beside it.
        const remote = join(tmp, "remote.git");
        const source = join(tmp, "pushing-source");
        execFileSync("git", ["init", "--quiet", "--bare", "--initial-branch", "main", remote]);
        execFileSync("git", ["init", "--quiet", "--initial-branch", "main", source]);
        yield* Effect.promise(() => commit(source, "first.txt", "first"));
        git(source, "remote", "add", "origin", remote);
        git(source, "push", "--quiet", "--set-upstream", "origin", "main");

        const directory = join(tmp, "pushing-change", "repo");
        yield* repositories.provisionClone({
          source: AbsolutePath.make(source),
          directory: AbsolutePath.make(directory),
          branch: "my-change",
          createMissing: true,
        });
        const mine = yield* Effect.promise(() => commit(directory, "mine.txt", "the change's work"));
        yield* repositories.pushBranch({
          directory: AbsolutePath.make(directory),
          fallbackBranch: "my-change",
        });

        expect(git(remote, "rev-parse", "my-change")).toBe(mine);
        // The repository it came from was not pushed to, and the clone's branch follows the remote.
        expect(git(source, "branch", "--list", "my-change")).toBe("");
        expect(git(directory, "rev-parse", "--abbrev-ref", "my-change@{upstream}")).toBe("origin/my-change");
      }),
    ),
  TEST_TIMEOUT_MS,
);
