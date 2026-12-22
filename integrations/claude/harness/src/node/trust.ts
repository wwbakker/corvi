/** The file system half of Claude Code trust (`../trustModel.ts`): find the repository a launch
 * directory is in, and update Claude's global configuration file — trusting the changes root and
 * that repository, forgetting entries under the changes root whose directory is gone — only when
 * something differs. The write is a sibling file renamed over the original, with its mode kept, so
 * a claude reading it sees a whole old file or a whole new one. A file that is not a JSON object is
 * never replaced. */
import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { access, lstat, mkdir, readFile, realpath, stat } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { Duration, Effect } from "effect";

import { trimTrailingSeparators } from "@corvi/contracts/paths";

import {
  ClaudeAccountError,
  ClaudeTrustError,
  claudeGlobalConfigFile,
  claudeProjectsUnder,
  claudeTrustDirectories,
  withClaudeTrust,
} from "../trustModel.ts";
import { isWithin } from "@corvi/agents/paths";
import { keyedLock, writeFileAtomic } from "@corvi/agents/node";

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
    const failure = (cause: unknown): ClaudeTrustError =>
      new ClaudeTrustError({ file, message: `cannot write ${file}`, cause });
    yield* Effect.tryPromise({ try: () => mkdir(dirname(file), { recursive: true }), catch: failure });
    yield* writeFileAtomic(file, `${JSON.stringify(config, null, 2)}\n`, { mode }).pipe(
      Effect.mapError((error) => failure(error.cause)),
    );
  });

/** One lock per configuration file, so two launches in this process never read the file before
 * the other has written it. */
const configLock = keyedLock();

/** The helper Omarchy's `claude` dispatcher asks for the selected account's configuration
 * directory, just before it runs the real CLI with `CLAUDE_CONFIG_DIR` set to it. */
const OMARCHY_ACCOUNT_HOME = "omarchy-agent-account-home";

/** Where Omarchy's dispatchers are: a `claude` found here is one, as `omarchy-agent-account-exec`
 * itself tells them from the real CLI. */
const OMARCHY_DISPATCHERS = "/omarchy/agent-accounts/bin/";

const accountError = (message: string, cause?: unknown): ClaudeAccountError =>
  new ClaudeAccountError({ helper: OMARCHY_ACCOUNT_HOME, message, cause });

/** The program a shell finds for `name` on `path`: the first executable file of that name. */
const firstOnPath = (name: string, path: string): Effect.Effect<string | undefined> =>
  Effect.gen(function* () {
    for (const directory of path.split(":")) {
      if (directory === "") continue;
      const candidate = join(directory, name);
      const executable = yield* Effect.tryPromise(async () => {
        await access(candidate, constants.X_OK);
        return (await stat(candidate)).isFile();
      }).pipe(Effect.orElseSucceed(() => false));
      if (executable) return candidate;
    }
    return undefined;
  });

/** What `omarchy-agent-account-home claude` prints, run with `env`; `""` when it is not on
 * `env.PATH`. Interrupting the lookup kills the helper. */
const askAccountHome = (env: Readonly<Record<string, string>>): Effect.Effect<string, ClaudeAccountError> =>
  Effect.callback<string, ClaudeAccountError>((resume) => {
    const child = execFile(OMARCHY_ACCOUNT_HOME, ["claude"], { env, encoding: "utf8" }, (error, stdout) => {
      if (error === null) resume(Effect.succeed(stdout));
      else if (errorCode(error) === "ENOENT") resume(Effect.succeed(""));
      else
        resume(
          Effect.fail(accountError(`${OMARCHY_ACCOUNT_HOME} claude failed: ${error.message.trim()}`, error)),
        );
    });
    return Effect.sync(() => {
      child.kill();
    });
  });

/** The environment a claude started with `env` reads its configuration with. It is `env` itself
 * when `env` sets `CLAUDE_CONFIG_DIR`, when the first `claude` on `env.PATH` is not Omarchy's
 * dispatcher, or when `env.PATH` holds no `omarchy-agent-account-home`. Otherwise the dispatcher
 * sets `CLAUDE_CONFIG_DIR` only inside its own process: the helper it runs is asked the same
 * question with the same `env`, so the answer is the account it is about to pick. A blank answer
 * is the main account, whose configuration is the default. Fails when the helper is there but
 * fails, takes longer than `timeout` (two seconds unless given), or answers with anything but one
 * absolute directory. */
export const claudeAccountEnvironment = (
  env: Readonly<Record<string, string | undefined>>,
  options: { readonly timeout?: Duration.Duration } = {},
): Effect.Effect<Readonly<Record<string, string | undefined>>, ClaudeAccountError> =>
  Effect.gen(function* () {
    if (env.CLAUDE_CONFIG_DIR || !env.PATH) return env;
    const claude = yield* firstOnPath("claude", env.PATH);
    if (claude === undefined || !claude.includes(OMARCHY_DISPATCHERS)) return env;
    const defined = Object.fromEntries(
      Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined),
    );
    const timeout = options.timeout ?? Duration.seconds(2);
    const answer = yield* askAccountHome(defined).pipe(
      Effect.timeout(timeout),
      Effect.catchTag("TimeoutError", () =>
        Effect.fail(
          accountError(`${OMARCHY_ACCOUNT_HOME} claude timed out after ${Duration.format(timeout)}`),
        ),
      ),
    );
    // As the dispatcher's `$(…)` reads it: only the trailing line ends go.
    const home = answer.replace(/\n+$/, "");
    if (home === "") return env;
    if (!isAbsolute(home) || /[\r\n\0]/.test(home)) {
      return yield* accountError(
        `${OMARCHY_ACCOUNT_HOME} claude did not print one absolute directory: ${JSON.stringify(home)}`,
      );
    }
    return { ...env, CLAUDE_CONFIG_DIR: home };
  });

/** Make a claude started in `directory` start without asking to trust it, when `directory` is the
 * changes root or under it: trust the changes root, and the repository `directory` is in when
 * that repository is under the changes root; forget entries under the changes root whose
 * directory is gone. Returns the directories trusted (none outside the changes root, where the
 * file is not touched). `env` is the claude's environment, for `CLAUDE_CONFIG_DIR`.
 * With `repositoriesThere`, the paths are another machine's: the root and those are trusted as they
 * are spelled, and no entry is forgotten, since nothing here says which directories are gone. */
export const trustClaudeDirectory = (input: {
  readonly changesRoot: string;
  readonly directory: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly home: string;
  readonly repositoriesThere?: readonly string[];
}): Effect.Effect<readonly string[], ClaudeTrustError> =>
  Effect.gen(function* () {
    const there = input.repositoriesThere;
    const changesRoot = there === undefined ? yield* resolved(input.changesRoot) : input.changesRoot;
    const directory = there === undefined ? yield* resolved(input.directory) : input.directory;
    const repositoryRoot = there === undefined ? yield* repositoryRootOf(directory, changesRoot) : undefined;
    const trust = [
      ...claudeTrustDirectories({
        changesRoot,
        directory,
        ...(repositoryRoot === undefined ? {} : { repositoryRoot }),
      }),
      ...(there ?? []),
    ];
    if (trust.length === 0) return trust;
    const file = claudeGlobalConfigFile(input.env, input.home);
    yield* configLock(file)(
      Effect.gen(function* () {
        const config = yield* readConfig(file);
        const forget =
          there === undefined ? yield* Effect.filter(claudeProjectsUnder(config, changesRoot), isGone) : [];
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
