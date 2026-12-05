/** The file system half of Claude Code trust (`../claudeTrust`): find the repository a launch
 * directory is in, and update Claude's global configuration file — trusting the changes root and
 * that repository, forgetting entries under the changes root whose directory is gone — only when
 * something differs. The write is a sibling file renamed over the original, with its mode kept, so
 * a claude reading it sees a whole old file or a whole new one. A file that is not a JSON object is
 * never replaced. */
import { randomUUID } from "node:crypto";
import { chmod, lstat, mkdir, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { Effect, Semaphore } from "effect";

import { trimTrailingSeparators } from "@corvi/contracts/paths";

import {
  ClaudeTrustError,
  claudeGlobalConfigFile,
  claudeProjectsUnder,
  claudeTrustDirectories,
  withClaudeTrust,
} from "../claudeTrust.ts";
import { isWithin } from "../transcripts.ts";

const errorCode = (cause: unknown): string | undefined =>
  typeof cause === "object" && cause !== null && "code" in cause ? String(cause.code) : undefined;

/** `path` with its links resolved, as claude sees its working directory; when that cannot be
 * resolved, `path` made absolute and normalized (no `..` that could step out of the changes
 * root), without a trailing separator. */
const resolved = (path: string): Effect.Effect<string> =>
  Effect.tryPromise(() => realpath(path)).pipe(
    Effect.orElseSucceed(() => resolve(path)),
    Effect.map((path) => trimTrailingSeparators(path) || path),
  );

/** Whether `path` is there: anything `lstat` cannot see (missing, unreadable) is not. */
const exists = (path: string): Effect.Effect<boolean> =>
  Effect.tryPromise(() => lstat(path)).pipe(
    Effect.map(() => true),
    Effect.orElseSucceed(() => false),
  );

/** Whether `path` is gone: missing, as opposed to present or unreadable (which keeps its entry). */
const isGone = (path: string): Effect.Effect<boolean> =>
  Effect.tryPromise({ try: () => lstat(path), catch: errorCode }).pipe(
    Effect.map(() => false),
    Effect.catch((code) => Effect.succeed(code === "ENOENT" || code === "ENOTDIR")),
  );

/** The root of the git repository `directory` is in, looked for up to (not including) the
 * changes root: the nearest directory holding `.git` (a directory, or a file in a worktree). */
const repositoryRootOf = (directory: string, changesRoot: string): Effect.Effect<string | undefined> =>
  Effect.gen(function* () {
    for (let current = directory; current !== changesRoot && isWithin(changesRoot, current);) {
      if (yield* exists(join(current, ".git"))) return current;
      const parent = dirname(current);
      if (parent === current) return undefined;
      current = parent;
    }
    return undefined;
  });

const readConfig = (file: string): Effect.Effect<unknown, ClaudeTrustError> =>
  Effect.gen(function* () {
    const text = yield* Effect.tryPromise({
      try: () => readFile(file, "utf8"),
      catch: (cause) => cause,
    }).pipe(
      Effect.catch((cause) =>
        errorCode(cause) === "ENOENT"
          ? Effect.succeed("{}")
          : Effect.fail(new ClaudeTrustError({ file, message: `cannot read ${file}`, cause })),
      ),
    );
    return yield* Effect.try({
      try: (): unknown => JSON.parse(text),
      catch: (cause) =>
        new ClaudeTrustError({ file, message: `${file} is not valid JSON; left as it is`, cause }),
    });
  });

const writeConfig = (file: string, config: unknown): Effect.Effect<void, ClaudeTrustError> =>
  Effect.gen(function* () {
    const mode = yield* Effect.tryPromise(() => stat(file)).pipe(
      Effect.map((stats) => stats.mode & 0o777),
      Effect.orElseSucceed(() => 0o600),
    );
    const temporary = `${file}.${randomUUID()}.tmp`;
    yield* Effect.tryPromise({
      try: async () => {
        await mkdir(dirname(file), { recursive: true });
        await writeFile(temporary, `${JSON.stringify(config, null, 2)}\n`, { encoding: "utf8", mode });
        // The mode `writeFile` gives is narrowed by the umask: set the kept one exactly.
        await chmod(temporary, mode);
        await rename(temporary, file);
      },
      catch: (cause) => new ClaudeTrustError({ file, message: `cannot write ${file}`, cause }),
    }).pipe(
      // A failure or an interruption leaves no temporary file behind.
      Effect.onError(() => Effect.promise(() => rm(temporary, { force: true }).catch(() => undefined))),
    );
  });

/** One lock per configuration file, created the first time it is needed, so two launches in this
 * process never read the file before the other has written it. Synchronous get-or-create: no
 * fiber can interleave between the read and the set. */
const locks = new Map<string, Semaphore.Semaphore>();
const lockFor = (file: string): Semaphore.Semaphore => {
  let lock = locks.get(file);
  if (lock === undefined) {
    lock = Semaphore.makeUnsafe(1);
    locks.set(file, lock);
  }
  return lock;
};

/** Make a claude started in `directory` start without asking to trust it, when `directory` is the
 * changes root or under it: trust the changes root, and the repository `directory` is in when
 * that repository is under the changes root; forget entries under the changes root whose
 * directory is gone. Returns the directories trusted (none outside the changes root, where the
 * file is not touched). `env` is the claude's environment, for `CLAUDE_CONFIG_DIR`. */
export const trustClaudeDirectory = (input: {
  readonly changesRoot: string;
  readonly directory: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly home: string;
}): Effect.Effect<readonly string[], ClaudeTrustError> =>
  Effect.gen(function* () {
    const changesRoot = yield* resolved(input.changesRoot);
    const directory = yield* resolved(input.directory);
    const repositoryRoot = yield* repositoryRootOf(directory, changesRoot);
    const trust = claudeTrustDirectories({
      changesRoot,
      directory,
      ...(repositoryRoot === undefined ? {} : { repositoryRoot }),
    });
    if (trust.length === 0) return trust;
    const file = claudeGlobalConfigFile(input.env, input.home);
    yield* lockFor(file).withPermits(1)(
      Effect.gen(function* () {
        const config = yield* readConfig(file);
        const forget = yield* Effect.filter(claudeProjectsUnder(config, changesRoot), isGone);
        const updated = withClaudeTrust(config, { trust, forget });
        if (updated === undefined) {
          return yield* new ClaudeTrustError({
            file,
            message: `${file} is not a JSON object with a projects object; left as it is`,
          });
        }
        if (updated.changed) yield* writeConfig(file, updated.config);
      }),
    );
    return trust;
  });
