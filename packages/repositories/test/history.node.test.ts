import { expect, test } from "bun:test";
import { chmod, mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Effect, Layer } from "effect";

import { AbsolutePath } from "@corvi/contracts/paths";
import { NotARepository, Repositories, layer as repositoriesLayer } from "../src/repositories.ts";
import { layer as commandLayer } from "../src/node/command.ts";
import { layer as gitLayer } from "../src/node/git.ts";
import { Fixture, git, runScoped, sandboxLayer } from "./sandbox.ts";

const EFFECT_TIMEOUT_MS = 30_000;
const TEST_TIMEOUT_MS = 90_000;

const nodeLayer: Layer.Layer<Repositories> = repositoriesLayer.pipe(
  Layer.provide(gitLayer.pipe(Layer.provide(commandLayer))),
);

const AUTHOR = { name: "Corvi", email: "corvi@localhost" };

/** A folder with one file in it, made a repository, and the operations on it. */
const inNewRepository = (
  body: (input: {
    readonly folder: string;
    readonly repositories: Repositories["Service"];
    readonly commit: () => ReturnType<Repositories["Service"]["commitEverything"]>;
  }) => Effect.Effect<void, unknown>,
): Promise<void> =>
  runScoped(
    Effect.gen(function* () {
      const { tmp } = yield* Fixture;
      const repositories = yield* Repositories;
      const folder = join(tmp, "notes");
      yield* Effect.promise(() => mkdir(folder));
      yield* Effect.promise(() => writeFile(join(folder, "a.md"), "one\n"));
      const directory = AbsolutePath.make(folder);
      expect(yield* repositories.initializeRepository(directory)).toBe("created");
      yield* body({
        folder,
        repositories,
        commit: () =>
          repositories.commitEverything({
            directory,
            message: "Saved",
            author: AUTHOR,
            maxNewFileBytes: 1000,
          }),
      });
    }),
    Layer.merge(sandboxLayer, nodeLayer),
    EFFECT_TIMEOUT_MS,
  );

const put = (folder: string, name: string, text: string): Effect.Effect<void> =>
  Effect.promise(() => writeFile(join(folder, name), text));

test(
  "everything is committed by the author given, deletions too, and never an ignored file",
  () =>
    inNewRepository(({ folder, repositories, commit }) =>
      Effect.gen(function* () {
        const directory = AbsolutePath.make(folder);
        expect(yield* repositories.initializeRepository(directory)).toBe("existing");
        expect(yield* repositories.latestCommit(directory)).toBeUndefined();
        expect((yield* commit())._tag).toBe("Committed");
        expect(git(folder, "log", "-1", "--format=%an <%ae> %cn %s")).toBe(
          "Corvi <corvi@localhost> Corvi Saved",
        );
        const latest = yield* repositories.latestCommit(directory);
        expect(latest?.subject).toBe("Saved");
        expect(Date.parse(latest?.at ?? "")).toBeGreaterThan(0);

        yield* put(folder, ".gitignore", "out/\n");
        yield* Effect.promise(() => mkdir(join(folder, "out")));
        yield* put(folder, "out/big.log", "x".repeat(5000));
        yield* Effect.promise(() => rm(join(folder, "a.md")));
        expect((yield* repositories.uncommittedPaths(directory)).map((file) => file.path)).toEqual([
          ".gitignore",
          "a.md",
        ]);
        expect((yield* commit())._tag).toBe("Committed");
        expect(git(folder, "ls-files")).toBe(".gitignore");
        expect(yield* commit()).toEqual({ _tag: "Clean" });
      }),
    ),
  TEST_TIMEOUT_MS,
);

test(
  "a signing key and hooks in the configuration do not stop it, and no hook runs",
  () =>
    inNewRepository(({ folder, commit }) =>
      Effect.gen(function* () {
        const hooks = join(folder, "..", "hooks");
        yield* Effect.promise(() => mkdir(hooks));
        for (const hook of ["pre-commit", "commit-msg", "post-commit"]) {
          yield* put(hooks, hook, `#!/bin/sh\ntouch "${join(hooks, `${hook}-ran`)}"\nexit 1\n`);
          yield* Effect.promise(() => chmod(join(hooks, hook), 0o755));
        }
        git(folder, "config", "core.hooksPath", hooks);
        git(folder, "config", "commit.gpgSign", "true");
        git(folder, "config", "gpg.program", "/nonexistent/gpg");
        expect((yield* commit())._tag).toBe("Committed");
        expect((yield* Effect.promise(() => Array.fromAsync(new Bun.Glob("*-ran").scan(hooks)))).length).toBe(
          0,
        );
      }),
    ),
  TEST_TIMEOUT_MS,
);

test(
  "a folder whose own repository is gone commits nothing into the one around it",
  () =>
    inNewRepository(({ folder, repositories, commit }) =>
      Effect.gen(function* () {
        const around = join(folder, "..");
        git(around, "init", "--quiet");
        yield* Effect.promise(() => rm(join(folder, ".git"), { recursive: true }));
        const directory = AbsolutePath.make(folder);
        expect(yield* Effect.flip(commit())).toBeInstanceOf(NotARepository);
        // Nor is the one around it read as if it were the folder's.
        expect(yield* Effect.flip(repositories.uncommittedPaths(directory))).toBeInstanceOf(NotARepository);
        expect(yield* Effect.flip(repositories.latestCommit(directory))).toBeInstanceOf(NotARepository);
        expect(git(around, "status", "--porcelain")).toContain("notes/");
        // It is made one of its own again, not taken for the one around it.
        expect(yield* repositories.initializeRepository(directory)).toBe("created");
        expect((yield* commit())._tag).toBe("Committed");
      }),
    ),
  TEST_TIMEOUT_MS,
);

test(
  "it leaves a merge and a held lock alone",
  () =>
    inNewRepository(({ folder, commit }) =>
      Effect.gen(function* () {
        yield* commit();
        yield* put(folder, "a.md", "two\n");
        yield* put(folder, ".git/index.lock", "");
        expect(yield* commit()).toEqual({ _tag: "InProgress", what: "another git command" });
        yield* Effect.promise(() => rm(join(folder, ".git/index.lock")));
        yield* put(folder, ".git/MERGE_HEAD", `${git(folder, "rev-parse", "HEAD")}\n`);
        expect(yield* commit()).toEqual({ _tag: "InProgress", what: "a merge" });
        expect(git(folder, "rev-list", "--count", "HEAD")).toBe("1");
      }),
    ),
  TEST_TIMEOUT_MS,
);

test(
  "a new file over the limit is named, and nothing is committed",
  () =>
    inNewRepository(({ folder, commit }) =>
      Effect.gen(function* () {
        yield* put(folder, "movie.bin", "x".repeat(1001));
        const outcome = yield* commit();
        expect(outcome._tag === "TooLarge" ? outcome.files.map((file) => file.path) : outcome).toEqual([
          "movie.bin",
        ]);
        expect(git(folder, "status", "--porcelain")).toContain("?? a.md");
        // Staging it by hand does not let it in.
        git(folder, "add", "movie.bin");
        expect((yield* commit())._tag).toBe("TooLarge");
      }),
    ),
  TEST_TIMEOUT_MS,
);
