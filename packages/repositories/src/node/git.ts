/** The real Git adapter: explicit `-C` arguments, no shell, porcelain output parsed strictly.
 *
 * Ported from `opencode/packages/core/src/git.ts` and narrowed to the slice's operations.
 * Exit codes are data; only a spawn failure is a `CommandError`.
 */
import { lstatSync, realpathSync, statSync } from "node:fs";
import { appendFile, copyFile, mkdir, readFile, rm, stat } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { Effect, Layer } from "effect";

import { AbsolutePath } from "@corvi/contracts/paths";
import * as Git from "../git.ts";
import { Command, type CommandResult } from "./command.ts";
import { parseBranchStatus, parseUnrecoverable } from "./status.ts";
import { parseWorktreeList } from "../porcelain.ts";

const resolvePath = (cwd: string, value: string): AbsolutePath => {
  const normalized = value.replace(/[\r\n]+$/, "");
  return AbsolutePath.make(isAbsolute(normalized) ? normalized : resolve(cwd, normalized));
};

const isThere = (path: string): boolean => lstatSync(path, { throwIfNoEntry: false }) !== undefined;

const isDirectory = (path: string): boolean => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};

/** A file's size on disk without following a symlink; 0 when it is not there. */
const sizeOf = (path: string): number => {
  try {
    return lstatSync(path).size;
  } catch {
    return 0;
  }
};

/** What porcelain v2's XY letters say happened to a tracked path, from the shelf's vocabulary. */
const changeOf = (xy: string): Git.PathChange => {
  if (xy.includes("D")) return "deleted";
  if (xy.startsWith("A")) return "added";
  return "modified";
};

/** The diff options a patch is written with: whatever the user's configuration says about
 * colour, external diff drivers, text conversion, prefixes or relative paths, the patch is one
 * `git apply` reads back exactly. */
const PATCH_OPTIONS: readonly string[] = [
  "--binary",
  "--no-color",
  "--no-ext-diff",
  "--no-textconv",
  "--no-renames",
  "--no-relative",
  "--src-prefix=a/",
  "--dst-prefix=b/",
];

/** The remote a clone knows its source repository by, when the source has remotes of its own. */
const { CLONE_SOURCE_REMOTE } = Git;

/** Where a clone writes down the repository it was made from. */
const CLONE_SOURCE_KEY = "corvi.source";

/** The `core` settings `git clone` decides for the new repository itself. */
const CLONE_OWN_CORE = new Set([
  "core.repositoryformatversion",
  "core.bare",
  "core.worktree",
  "core.logallrefupdates",
  "core.filemode",
  "core.ignorecase",
  "core.precomposeunicode",
  "core.symlinks",
]);

/** Whether a setting of the source's own configuration belongs in a clone of it: who commits and
 * how, its remotes, where its hooks are. Not what describes the source's own files and branches. */
const copiesToClone = (key: string): boolean => {
  const section = key.slice(0, key.indexOf("."));
  if (["branch", "extensions", "submodule", "corvi"].includes(section)) return false;
  return !CLONE_OWN_CORE.has(key);
};

/** The files in the git directory that say git is in the middle of something, and what. */
const IN_PROGRESS = [
  ["index.lock", "another git command"],
  ["MERGE_HEAD", "a merge"],
  ["rebase-merge", "a rebase"],
  ["rebase-apply", "a rebase"],
  ["CHERRY_PICK_HEAD", "a cherry-pick"],
  ["REVERT_HEAD", "a revert"],
] as const;

/** How many paths one `git clean` names, so a long list stays under the argument limit. */
const PATHS_PER_COMMAND = 200;

export const layer: Layer.Layer<Git.Service, never, Command> = Layer.effect(
  Git.Service,
  Effect.gen(function* () {
    const command = yield* Command;

    const run = (
      operation: Git.OperationError["operation"],
      cwd: string,
      args: readonly string[],
    ): Effect.Effect<CommandResult, Git.OperationError> =>
      command.run({ program: "git", args, cwd }).pipe(
        Effect.mapError(
          (cause) =>
            new Git.OperationError({
              operation,
              message: cause.message,
              directory: cwd,
              cause,
            }),
        ),
      );

    /** A non-zero exit as a `Git.OperationError`, or the result unchanged. `message` overrides
     * git's stderr (a context-specific sentence, or a hint-filtered one). */
    const expectOk = (
      result: CommandResult,
      operation: Git.OperationError["operation"],
      directory: string,
      fallback: string,
      options: { readonly message?: string; readonly exitCode?: boolean } = {},
    ): Effect.Effect<CommandResult, Git.OperationError> =>
      result.exitCode === 0
        ? Effect.succeed(result)
        : Effect.fail(
            new Git.OperationError({
              operation,
              directory,
              message: options.message ?? (result.stderr.trim() || fallback),
              ...(options.exitCode ? { exitCode: result.exitCode } : {}),
            }),
          );

    const discover = Effect.fn("Git.repo.discover")(function* (directory: AbsolutePath) {
      if (!(yield* Effect.sync(() => isDirectory(directory)))) return undefined;
      const [top, gitDir, commonDir] = yield* Effect.all([
        run("discover", directory, ["rev-parse", "--show-toplevel"]),
        run("discover", directory, ["rev-parse", "--git-dir"]),
        run("discover", directory, ["rev-parse", "--git-common-dir"]),
      ]);
      if (top.exitCode !== 0 || gitDir.exitCode !== 0 || commonDir.exitCode !== 0) return undefined;
      const worktree = top.stdout.trim() ? resolvePath(directory, top.stdout) : directory;
      return new Git.Repository({
        worktree,
        gitDirectory: resolvePath(directory, gitDir.stdout),
        commonDirectory: resolvePath(directory, commonDir.stdout),
      });
    });

    const discoverTop = Effect.fn("Git.repo.discoverTop")(function* (directory: AbsolutePath) {
      const repository = yield* discover(directory);
      if (repository === undefined) return undefined;
      const prefix = yield* run("discover", directory, ["rev-parse", "--show-prefix"]);
      return prefix.exitCode === 0 && prefix.stdout.trim() === "" ? repository : undefined;
    });

    const initialize = Effect.fn("Git.repo.initialize")(function* (directory: AbsolutePath) {
      const result = yield* run("create", directory, [
        "init",
        "--quiet",
        "--initial-branch=main",
        "--template=",
      ]);
      yield* expectOk(result, "create", directory, "git init failed");
    });

    const inProgress = Effect.fn("Git.status.inProgress")(function* (repository: Git.Repository) {
      return yield* Effect.sync(
        () => IN_PROGRESS.find(([name]) => isThere(join(repository.gitDirectory, name)))?.[1],
      );
    });

    const head = Effect.fn("Git.history.head")(function* (repository: Git.Repository) {
      const result = yield* run("discover", repository.worktree, ["rev-parse", "HEAD"]);
      return result.exitCode === 0 ? result.stdout.trim() || undefined : undefined;
    });

    const latestCommit = Effect.fn("Git.history.latestCommit")(function* (repository: Git.Repository) {
      if ((yield* head(repository)) === undefined) return undefined;
      const result = yield* run("discover", repository.worktree, [
        "log",
        "-1",
        "--no-show-signature",
        "--format=%h%x00%cI%x00%s",
      ]);
      yield* expectOk(result, "discover", repository.worktree, "git log failed");
      const [hash = "", at = "", subject = ""] = result.stdout.trim().split("\0");
      return { hash, at, subject } satisfies Git.LatestCommit;
    });

    const branch = Effect.fn("Git.history.branch")(function* (repository: Git.Repository) {
      const result = yield* run("discover", repository.worktree, [
        "symbolic-ref",
        "--quiet",
        "--short",
        "HEAD",
      ]);
      return result.exitCode === 0 ? result.stdout.trim() || undefined : undefined;
    });

    const branchExists = Effect.fn("Git.history.branchExists")(function* (
      repository: Git.Repository,
      branch: string,
    ) {
      const result = yield* run("upstream", repository.worktree, [
        "show-ref",
        "--verify",
        "--quiet",
        `refs/heads/${branch}`,
      ]);
      if (result.exitCode === 0) return true;
      if (result.exitCode === 1) return false;
      return yield* new Git.OperationError({
        operation: "upstream",
        directory: repository.worktree,
        message: result.stderr.trim() || "git show-ref failed",
      });
    });

    const resolveExistingBranch = Effect.fn("Git.history.resolveExistingBranch")(function* (
      repository: Git.Repository,
      name: string,
    ) {
      const fail = (message: string): Git.OperationError =>
        new Git.OperationError({ operation: "checkout", directory: repository.worktree, message });
      const refs = yield* run("checkout", repository.worktree, [
        "for-each-ref",
        "--format=%(refname)%09%(upstream)%09%(symref)",
        "refs/heads",
        "refs/remotes",
      ]);
      if (refs.exitCode !== 0) return yield* fail(refs.stderr.trim() || "could not read branches");
      const remotes = yield* run("checkout", repository.worktree, ["remote"]);
      if (remotes.exitCode !== 0) return yield* fail(remotes.stderr.trim() || "could not read remotes");
      const remoteNames = remotes.stdout
        .trim()
        .split("\n")
        .filter(Boolean)
        .sort((a, b) => b.length - a.length);
      const entries = refs.stdout
        .split("\n")
        .filter(Boolean)
        .map((line) => {
          const [ref = "", upstream = "", symref = ""] = line.split("\t");
          return { ref, upstream, symref };
        });
      const locals = entries.filter((entry) => entry.ref.startsWith("refs/heads/"));
      const remoteBranches = entries.filter(
        (entry) => entry.ref.startsWith("refs/remotes/") && !entry.symref,
      );
      const remoteOf = (ref: string): string | undefined =>
        remoteNames.find((remote) => ref.startsWith(`refs/remotes/${remote}/`));
      const resolved = (branch: string, ref?: string): Git.ExistingBranch => {
        const remote = ref ? remoteOf(ref) : undefined;
        return { branch, ...(remote && ref ? { remote, remoteRef: ref.slice("refs/remotes/".length) } : {}) };
      };
      // Exact local names win, including names with slashes or names that look remote-qualified.
      const local = locals.find((entry) => entry.ref === `refs/heads/${name}`);
      if (local) {
        const upstream = remoteBranches.find((entry) => entry.ref === local.upstream)?.ref;
        const counterpart = remoteBranches.find((entry) => entry.ref === `refs/remotes/origin/${name}`)?.ref;
        return resolved(name, upstream ?? (!local.upstream ? counterpart : undefined));
      }
      const explicit = remoteBranches.find((entry) => entry.ref === `refs/remotes/${name}`);
      const candidates = explicit
        ? [explicit]
        : remoteBranches.filter((entry) => {
            const remote = remoteOf(entry.ref);
            return remote && entry.ref === `refs/remotes/${remote}/${name}`;
          });
      if (candidates.length !== 1)
        return yield* fail(
          candidates.length ? `ambiguous remote branch: ${name}` : `branch not found: ${name}`,
        );
      const selected = candidates[0];
      if (!selected) return yield* fail(`branch not found: ${name}`);
      const remote = remoteOf(selected.ref);
      if (!remote) return yield* fail(`branch has no configured remote: ${name}`);
      const branch = selected.ref.slice(`refs/remotes/${remote}/`.length);
      const corresponding = locals.find((entry) => entry.ref === `refs/heads/${branch}`);
      if (corresponding?.upstream && corresponding.upstream !== selected.ref)
        return yield* fail(`local branch ${branch} tracks ${corresponding.upstream}, not ${selected.ref}`);
      return resolved(branch, selected.ref);
    });

    const refExists = Effect.fn("Git.history.refExists")(function* (repository: Git.Repository, ref: string) {
      const result = yield* run("upstream", repository.worktree, [
        "rev-parse",
        "--verify",
        "--quiet",
        `${ref}^{commit}`,
      ]);
      if (result.exitCode === 0) return true;
      if (result.exitCode === 1) return false;
      return yield* new Git.OperationError({
        operation: "upstream",
        directory: repository.worktree,
        message: result.stderr.trim() || "git rev-parse failed",
      });
    });

    const isAncestor = Effect.fn("Git.history.isAncestor")(function* (
      repository: Git.Repository,
      input: { readonly ancestor: string; readonly descendant: string },
    ) {
      const result = yield* run("integration", repository.worktree, [
        "merge-base",
        "--is-ancestor",
        input.ancestor,
        input.descendant,
      ]);
      if (result.exitCode === 0) return true;
      if (result.exitCode === 1) return false;
      // An unresolvable ref lands here as "not a proof", matching `integration.proven`.
      return false;
    });

    const upstream = Effect.fn("Git.history.upstream")(function* (repository: Git.Repository) {
      const branchName = yield* run("upstream", repository.worktree, [
        "symbolic-ref",
        "--quiet",
        "--short",
        "HEAD",
      ]);
      if (branchName.exitCode !== 0) return { _tag: "NoUpstream" } as const;
      const name = branchName.stdout.trim();
      // The config, not the resolved ref: a configured upstream whose target is missing is
      // unavailable, not the same as no upstream at all.
      const configured = yield* run("upstream", repository.worktree, [
        "config",
        "--get",
        `branch.${name}.remote`,
      ]);
      if (configured.exitCode !== 0) return { _tag: "NoUpstream" } as const;
      const counts = yield* run("upstream", repository.worktree, [
        "rev-list",
        "--left-right",
        "--count",
        "HEAD...@{upstream}",
      ]);
      if (counts.exitCode !== 0) return { _tag: "Unavailable" } as const;
      const [ahead, behind] = counts.stdout.trim().split(/\s+/);
      return { _tag: "Counted", ahead: Number(ahead ?? 0), behind: Number(behind ?? 0) } as const;
    });

    const defaultRemoteBranch = Effect.fn("Git.history.defaultRemoteBranch")(function* (
      repository: Git.Repository,
      remote = "origin",
    ) {
      const result = yield* run("upstream", repository.worktree, [
        "symbolic-ref",
        `refs/remotes/${remote}/HEAD`,
      ]);
      if (result.exitCode !== 0) return undefined;
      const ref = result.stdout.trim();
      const prefix = `refs/remotes/${remote}/`;
      return ref.startsWith(prefix) ? ref.slice(prefix.length) || undefined : undefined;
    });

    const hasRemote = Effect.fn("Git.repo.hasRemote")(function* (
      repository: Git.Repository,
      remote?: string,
    ) {
      const result = yield* run("discover", repository.worktree, ["remote"]);
      if (result.exitCode !== 0) return false;
      const names = result.stdout
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean);
      return remote ? names.includes(remote) : names.length > 0;
    });

    const remoteUrl = Effect.fn("Git.repo.remoteUrl")(function* (
      repository: Git.Repository,
      remote = "origin",
    ) {
      const result = yield* run("discover", repository.worktree, ["remote", "get-url", remote]);
      return result.exitCode === 0 ? result.stdout.trim() || undefined : undefined;
    });

    const upstreamTip = Effect.fn("Git.history.upstreamTip")(function* (repository: Git.Repository) {
      const result = yield* run("upstream", repository.worktree, [
        "rev-parse",
        "--verify",
        "--quiet",
        "@{upstream}",
      ]);
      return result.exitCode === 0 ? result.stdout.trim() || undefined : undefined;
    });

    const upstreamCommits = Effect.fn("Git.history.upstreamCommits")(function* (repository: Git.Repository) {
      // One line per commit: the sha, a unit separator no subject can carry, then the subject.
      // An empty range — up to date, or no upstream at all — is an empty list, not a failure.
      const result = yield* run("upstream", repository.worktree, [
        "log",
        "--format=%H%x1f%s",
        "HEAD..@{upstream}",
      ]);
      if (result.exitCode !== 0) return [];
      return result.stdout
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line): Git.IncomingCommit => {
          const split = line.indexOf("\x1f");
          return { sha: line.slice(0, split), subject: line.slice(split + 1) };
        });
    });

    const defaultBranch = Effect.fn("Git.history.defaultBranch")(function* (repository: Git.Repository) {
      const remote = yield* defaultRemoteBranch(repository);
      if (remote) return `origin/${remote}`;
      for (const name of ["main", "master"]) {
        const exists = yield* run("upstream", repository.worktree, [
          "show-ref",
          "--verify",
          "--quiet",
          `refs/heads/${name}`,
        ]);
        if (exists.exitCode === 0) return name;
      }
      return undefined;
    });

    const statusWorkingTree = Effect.fn("Git.status.workingTree")(function* (repository: Git.Repository) {
      // Porcelain v2: every entry starts with its kind, so output trimmed by a shell still parses.
      // NUL-separated so a path is never quoted or split; a rename or copy carries its origin as
      // the next field, which is skipped.
      const result = yield* run("status", repository.worktree, ["status", "--porcelain=v2", "-z"]);
      yield* expectOk(result, "status", repository.worktree, "git status failed");
      // The path follows a fixed number of space-separated fields, and may itself hold spaces.
      const pathAfter = (entry: string, fields: number): string => entry.split(" ").slice(fields).join(" ");
      const tracked: string[] = [];
      const untracked: string[] = [];
      const entries = result.stdout.split("\0");
      for (let index = 0; index < entries.length; index++) {
        const entry = entries[index] ?? "";
        if (entry.startsWith("? ")) untracked.push(entry.slice(2));
        else if (entry.startsWith("1 ")) tracked.push(pathAfter(entry, 8));
        else if (entry.startsWith("2 ")) {
          tracked.push(pathAfter(entry, 9));
          index++;
        } else if (entry.startsWith("u ")) tracked.push(pathAfter(entry, 10));
      }
      return { tracked, untracked } satisfies Git.WorkingTree;
    });

    const branchStatus = Effect.fn("Git.status.branchStatus")(function* (repository: Git.Repository) {
      const result = yield* run("status", repository.worktree, [
        "status",
        "--porcelain=v2",
        "--branch",
        "-z",
        "--untracked-files=all",
      ]);
      yield* expectOk(result, "status", repository.worktree, result.stdout.trim() || "git status failed");
      return parseBranchStatus(result.stdout);
    });

    const countCommitsSince = Effect.fn("Git.history.countCommitsSince")(function* (
      repository: Git.Repository,
      from: string,
    ) {
      const result = yield* run("upstream", repository.worktree, ["rev-list", "--count", `${from}..HEAD`]);
      return result.exitCode === 0 ? Number(result.stdout.trim()) || 0 : 0;
    });

    const fileDiff = Effect.fn("Git.diff.file")(function* (
      repository: Git.Repository,
      input: { readonly path: string; readonly staged: boolean; readonly untracked: boolean },
    ) {
      const args = input.untracked
        ? ["diff", "--no-index", "--", "/dev/null", input.path]
        : ["diff", ...(input.staged ? ["--cached"] : []), "--", input.path];
      const result = yield* run("diff", repository.worktree, args);
      // Exit 1 is "there is a difference" for `--no-index`, which is the normal case.
      if (result.exitCode > 1)
        return yield* new Git.OperationError({
          operation: "diff",
          directory: repository.worktree,
          message: result.stderr.trim() || result.stdout.trim() || "git diff failed",
          exitCode: result.exitCode,
        });
      return result.stdout;
    });

    const commitEverything = Effect.fn("Git.commit.everything")(function* (
      repository: Git.Repository,
      input: { readonly message: string; readonly author: Git.CommitAuthor },
    ) {
      const added = yield* run("commit", repository.worktree, ["add", "--all", "--", "."]);
      yield* expectOk(added, "commit", repository.worktree, "git add failed", { exitCode: true });
      const committed = yield* run("commit", repository.worktree, [
        "-c",
        `user.name=${input.author.name}`,
        "-c",
        `user.email=${input.author.email}`,
        "-c",
        "commit.gpgSign=false",
        // `--no-verify` skips only the hooks that can refuse a commit, not the ones that run after it.
        "-c",
        "core.hooksPath=/dev/null",
        "commit",
        "--quiet",
        "--no-verify",
        "-m",
        input.message,
      ]);
      yield* expectOk(
        committed,
        "commit",
        repository.worktree,
        committed.stdout.trim() || "git commit failed",
        { exitCode: true },
      );
      const hash = yield* run("commit", repository.worktree, ["rev-parse", "--short", "HEAD"]);
      return hash.exitCode === 0 ? hash.stdout.trim() || undefined : undefined;
    });

    const commitPaths = Effect.fn("Git.commit.paths")(function* (
      repository: Git.Repository,
      input: { readonly message: string; readonly paths: readonly string[] },
    ) {
      const refused = (result: CommandResult): Git.OperationError =>
        new Git.OperationError({
          operation: "commit",
          directory: repository.worktree,
          message: result.stderr.trim() || result.stdout.trim() || "git commit failed",
          exitCode: result.exitCode,
        });
      // `add` with the paths records untracked files and deletions, which a plain commit would
      // not pick up; `commit` with the paths commits only them.
      const added = yield* run("commit", repository.worktree, ["add", "--", ...input.paths]);
      if (added.exitCode !== 0) return yield* refused(added);
      const committed = yield* run("commit", repository.worktree, [
        "commit",
        "-m",
        input.message,
        "--",
        ...input.paths,
      ]);
      if (committed.exitCode !== 0) return yield* refused(committed);
      const hash = yield* run("commit", repository.worktree, ["rev-parse", "--short", "HEAD"]);
      return hash.exitCode === 0 ? hash.stdout.trim() || undefined : undefined;
    });

    const push = Effect.fn("Git.sync.push")(function* (
      repository: Git.Repository,
      input: { readonly remote: string; readonly branch: string },
    ) {
      const result = yield* run("push", repository.worktree, ["push", "-u", input.remote, input.branch]);
      // git says what it did on stderr, and the last line of it is the useful half.
      const said = (result.stderr.trim() || result.stdout.trim()).split("\n");
      yield* expectOk(result, "push", repository.worktree, "git push failed", {
        message: said.join("\n") || "git push failed",
        exitCode: true,
      });
      return said.pop() ?? "";
    });

    const changedPaths = Effect.fn("Git.status.changedPaths")(function* (repository: Git.Repository) {
      const result = yield* run("status", repository.worktree, [
        "status",
        "--porcelain=v2",
        "-z",
        "--untracked-files=all",
      ]);
      yield* expectOk(result, "status", repository.worktree, "git status failed");
      const pathAfter = (entry: string, fields: number): string => entry.split(" ").slice(fields).join(" ");
      const found: Git.ChangedPath[] = [];
      const add = (path: string, change: Git.PathChange): void => {
        found.push({
          path,
          change,
          bytes: change === "deleted" ? 0 : sizeOf(join(repository.worktree, path)),
        });
      };
      const entries = result.stdout.split("\0");
      for (let index = 0; index < entries.length; index++) {
        const entry = entries[index] ?? "";
        if (entry.startsWith("? ")) add(entry.slice(2), "untracked");
        else if (entry.startsWith("1 ")) add(pathAfter(entry, 8), changeOf(entry.slice(2, 4)));
        else if (entry.startsWith("2 ")) {
          add(pathAfter(entry, 9), "renamed");
          index++;
        } else if (entry.startsWith("u ")) add(pathAfter(entry, 10), "conflicted");
      }
      return found.sort((a, b) => a.path.localeCompare(b.path));
    });

    const listedFiles = Effect.fn("Git.status.listedFiles")(function* (
      repository: Git.Repository,
      under: string,
    ) {
      // The directory is a literal path, never a pattern: `app/[id]` is a folder name, not a
      // character class.
      const pathspec = under === "" ? "." : `:(literal)${under}`;
      // Tracked files and untracked ones git does not ignore, NUL-separated so no path is quoted.
      const listed = yield* run("status", repository.worktree, [
        "ls-files",
        "-z",
        "--cached",
        "--others",
        "--exclude-standard",
        "--full-name",
        "--",
        pathspec,
      ]);
      yield* expectOk(listed, "status", repository.worktree, listed.stderr.trim() || "git ls-files failed");
      // A tracked file deleted from the working tree is still in the index, so it is taken away
      // again: git's own list of them, rather than a look at every file on disk.
      const deleted = yield* run("status", repository.worktree, [
        "ls-files",
        "-z",
        "--deleted",
        "--full-name",
        "--",
        pathspec,
      ]);
      yield* expectOk(deleted, "status", repository.worktree, deleted.stderr.trim() || "git ls-files failed");
      const gone = new Set(deleted.stdout.split("\0"));
      // A conflicted file is listed once per stage: the set folds it to one.
      const paths = new Set(listed.stdout.split("\0").filter((path) => path !== "" && !gone.has(path)));
      return [...paths].sort();
    });

    const ignoredPaths = Effect.fn("Git.status.ignoredPaths")(function* (
      repository: Git.Repository,
      paths: readonly string[],
    ) {
      // One path at a time, by exit code — 0 ignored, 1 not — so no quoted output is parsed. A
      // tracked file is never called ignored (no `--no-index`). The callers ask about one or two.
      const ignored: string[] = [];
      for (const path of paths) {
        const checked = yield* run("status", repository.worktree, ["check-ignore", "-q", "--", path]);
        if (checked.exitCode === 0) ignored.push(path);
        else if (checked.exitCode !== 1) {
          yield* expectOk(
            checked,
            "status",
            repository.worktree,
            checked.stderr.trim() || "git check-ignore failed",
          );
        }
      }
      return ignored;
    });

    const unrecoverablePaths = Effect.fn("Git.status.unrecoverablePaths")(function* (
      repository: Git.Repository,
      under: string,
    ) {
      const result = yield* run("status", repository.worktree, [
        "status",
        "--porcelain=v2",
        "-z",
        "--untracked-files=all",
        "--ignored=matching",
        "--",
        `:(literal)${under}`,
      ]);
      yield* expectOk(result, "status", repository.worktree, result.stderr.trim() || "git status failed");
      return parseUnrecoverable(result.stdout, under);
    });

    const movePath = Effect.fn("Git.move.path")(function* (
      repository: Git.Repository,
      input: { readonly from: string; readonly to: string },
    ) {
      const moved = yield* run("move", repository.worktree, ["mv", "--", input.from, input.to]);
      yield* expectOk(moved, "move", repository.worktree, moved.stderr.trim() || "git mv failed", {
        exitCode: true,
      });
    });

    const writePatch = Effect.fn("Git.patch.write")(function* (
      repository: Git.Repository,
      input: { readonly file: AbsolutePath; readonly untracked: readonly string[] },
    ) {
      const fail = (message: string): Git.OperationError =>
        new Git.OperationError({ operation: "patch", directory: repository.worktree, message });
      const fs = <A>(what: string, work: () => Promise<A>): Effect.Effect<A, Git.OperationError> =>
        Effect.tryPromise({
          try: work,
          catch: (cause) =>
            new Git.OperationError({
              operation: "patch",
              directory: repository.worktree,
              message: `${what}: ${cause instanceof Error ? cause.message : String(cause)}`,
              cause,
            }),
        });
      // Written by git itself (`--output`), never through captured stdout: a runner may trim
      // what a command prints, and a patch that lost its last newline does not apply.
      const tracked = yield* run("patch", repository.worktree, [
        "diff",
        ...PATCH_OPTIONS,
        `--output=${input.file}`,
        "HEAD",
        "--",
      ]);
      if (tracked.exitCode !== 0) return yield* fail(tracked.stderr.trim() || "git diff failed");
      const part = `${input.file}.part`;
      for (const path of input.untracked) {
        // `--no-index` against /dev/null is how git writes a file it does not know as a new one;
        // exit 1 means "there is a difference", which is the point.
        const created = yield* run("patch", repository.worktree, [
          "diff",
          "--no-index",
          ...PATCH_OPTIONS,
          `--output=${part}`,
          "--",
          "/dev/null",
          path,
        ]);
        if (created.exitCode > 1) return yield* fail(created.stderr.trim() || `git diff of ${path} failed`);
        const text = yield* fs("could not read the untracked file's patch", () => readFile(part));
        yield* fs("could not extend the patch", () => appendFile(input.file, text));
      }
      yield* fs("could not remove a temporary patch", () => rm(part, { force: true }));
      return (yield* fs("could not read the patch's size", () => stat(input.file))).size;
    });

    const patchApplies = Effect.fn("Git.patch.applies")(function* (
      repository: Git.Repository,
      input: { readonly file: AbsolutePath; readonly reverse: boolean },
    ) {
      const result = yield* run("patch", repository.worktree, [
        "apply",
        "--check",
        ...(input.reverse ? ["--reverse"] : []),
        input.file,
      ]);
      return result.exitCode === 0;
    });

    const applyPatch = Effect.fn("Git.patch.apply")(function* (
      repository: Git.Repository,
      input: { readonly file: AbsolutePath },
    ) {
      const result = yield* run("patch", repository.worktree, [
        "apply",
        "--3way",
        "--whitespace=nowarn",
        input.file,
      ]);
      if (result.exitCode !== 0)
        return {
          _tag: "Failed",
          message: result.stderr.trim() || result.stdout.trim() || "git apply failed",
        } satisfies Git.PatchApplication;
      // `--3way` applies through the index; the work was shelved as working-tree changes, so it
      // comes back as working-tree changes — an untracked file untracked again.
      const unstaged = yield* run("patch", repository.worktree, ["reset", "--quiet"]);
      if (unstaged.exitCode !== 0)
        return yield* new Git.OperationError({
          operation: "patch",
          directory: repository.worktree,
          message: unstaged.stderr.trim() || "git reset failed",
        });
      return { _tag: "Applied" } satisfies Git.PatchApplication;
    });

    const discardChanges = Effect.fn("Git.worktree.discardChanges")(function* (
      repository: Git.Repository,
      input: { readonly untracked: readonly string[] },
    ) {
      const fail = (result: CommandResult, what: string): Git.OperationError =>
        new Git.OperationError({
          operation: "discard",
          directory: repository.worktree,
          message: result.stderr.trim() || `${what} failed`,
        });
      const reset = yield* run("discard", repository.worktree, ["reset", "--hard", "--quiet", "HEAD"]);
      if (reset.exitCode !== 0) return yield* fail(reset, "git reset --hard");
      for (let start = 0; start < input.untracked.length; start += PATHS_PER_COMMAND) {
        const paths = input.untracked.slice(start, start + PATHS_PER_COMMAND);
        const cleaned = yield* run("discard", repository.worktree, [
          "clean",
          "--force",
          "--quiet",
          "--",
          ...paths,
        ]);
        if (cleaned.exitCode !== 0) return yield* fail(cleaned, "git clean");
      }
    });

    const integrationProven = Effect.fn("Git.integration.proven")(function* (
      repository: Git.Repository,
      input: { readonly branch: string; readonly base: string },
    ) {
      // An unknown base or branch is not a proof.
      const base = yield* run("integration", repository.worktree, [
        "rev-parse",
        "--verify",
        "--quiet",
        `${input.base}^{commit}`,
      ]);
      if (base.exitCode !== 0) return false;
      const branch = yield* run("integration", repository.worktree, [
        "rev-parse",
        "--verify",
        "--quiet",
        `${input.branch}^{commit}`,
      ]);
      if (branch.exitCode !== 0) return false;
      const ancestor = yield* run("integration", repository.worktree, [
        "merge-base",
        "--is-ancestor",
        input.branch,
        input.base,
      ]);
      if (ancestor.exitCode === 0) return true;
      if (ancestor.exitCode !== 1)
        return yield* new Git.OperationError({
          operation: "integration",
          directory: repository.worktree,
          message: ancestor.stderr.trim() || "git merge-base failed",
        });
      // Patch equivalence: every branch-only commit has an equivalent patch in the base. An
      // empty range is not a proof on its own; the ancestry check already answered that case.
      const cherry = yield* run("integration", repository.worktree, ["cherry", input.base, input.branch]);
      if (cherry.exitCode !== 0)
        return yield* new Git.OperationError({
          operation: "integration",
          directory: repository.worktree,
          message: cherry.stderr.trim() || "git cherry failed",
        });
      const lines = cherry.stdout
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean);
      if (lines.length > 0 && lines.every((line) => line.startsWith("-"))) return true;
      // A simulated merge: a squash merge of several commits matches no single patch, but merging
      // the branch into the base then changes nothing. A conflict, or a git without
      // `merge-tree --write-tree`, is not a proof.
      const merged = yield* run("integration", repository.worktree, [
        "merge-tree",
        "--write-tree",
        input.base,
        input.branch,
      ]);
      if (merged.exitCode !== 0) return false;
      const tree = merged.stdout.split("\n")[0]?.trim();
      const target = yield* run("integration", repository.worktree, ["rev-parse", `${input.base}^{tree}`]);
      return target.exitCode === 0 && tree !== undefined && tree !== "" && tree === target.stdout.trim();
    });

    const deleteBranch = Effect.fn("Git.sync.deleteBranch")(function* (
      repository: Git.Repository,
      branch: string,
    ) {
      const result = yield* run("remove", repository.worktree, ["branch", "-D", branch]);
      yield* expectOk(result, "remove", repository.worktree, "git branch -D failed");
    });

    const fetchRemote = Effect.fn("Git.sync.fetchRemote")(function* (
      repository: Git.Repository,
      remote = "origin",
    ) {
      const result = yield* run("checkout", repository.worktree, ["fetch", "--quiet", remote]);
      yield* expectOk(result, "checkout", repository.worktree, "git fetch failed");
    });

    const pullFastForward = Effect.fn("Git.sync.pullFastForward")(function* (repository: Git.Repository) {
      const result = yield* run("pull", repository.worktree, ["pull", "--ff-only"]);
      yield* expectOk(result, "pull", repository.worktree, "git pull --ff-only failed");
    });

    const mergeFastForwardOnly = Effect.fn("Git.sync.mergeFastForwardOnly")(function* (
      repository: Git.Repository,
      input: { readonly to: string },
    ) {
      const result = yield* run("merge", repository.worktree, ["merge", "--ff-only", input.to]);
      if (result.exitCode !== 0)
        return yield* new Git.OperationError({
          operation: "merge",
          directory: repository.worktree,
          // The verdict, not git's advice column: a refused fast-forward prints a `hint:` block
          // about rebasing that no report should carry. The refusal is an expected outcome, and
          // this message is the sentence shown for it.
          message:
            result.stderr
              .split("\n")
              .filter((line) => line.trim() && !line.startsWith("hint:"))
              .join(" ")
              .trim() || "git merge --ff-only failed",
        });
    });

    const switchToBranch = Effect.fn("Git.sync.switchToBranch")(function* (
      repository: Git.Repository,
      input: {
        readonly branch: string;
        readonly create?: boolean;
        readonly base?: string;
        readonly track?: string;
      },
    ) {
      const args = input.track
        ? ["switch", "--create", input.branch, "--track", input.track]
        : input.create
          ? ["switch", "--create", input.branch, ...(input.base ? ["--no-track", input.base] : [])]
          : ["switch", input.branch];
      const result = yield* run("checkout", repository.worktree, args);
      yield* expectOk(result, "checkout", repository.worktree, "git switch failed");
    });

    const setUpstream = Effect.fn("Git.sync.setUpstream")(function* (
      repository: Git.Repository,
      input: { readonly branch: string; readonly upstream: string },
    ) {
      const result = yield* run("checkout", repository.worktree, [
        "branch",
        "--quiet",
        `--set-upstream-to=${input.upstream}`,
        input.branch,
      ]);
      yield* expectOk(result, "checkout", repository.worktree, "git branch --set-upstream-to failed");
    });

    /** The names of a repository's remotes. */
    const remoteNames = (repository: Git.Repository): Effect.Effect<string[], Git.OperationError> =>
      Effect.map(run("discover", repository.worktree, ["remote"]), (result) =>
        result.stdout
          .split("\n")
          .map((name) => name.trim())
          .filter(Boolean),
      );

    /** A repository's own configuration (`.git/config`), in file order. */
    const localConfig = (
      repository: Git.Repository,
    ): Effect.Effect<{ key: string; value: string }[], Git.OperationError> =>
      Effect.map(run("discover", repository.worktree, ["config", "--local", "--list", "-z"]), (result) =>
        result.exitCode !== 0
          ? []
          : result.stdout
              .split("\0")
              .filter(Boolean)
              .map((entry) => {
                const at = entry.indexOf("\n");
                // A key written with no value (`[section]\n\tflag`) is git's way to say true;
                // written back as an empty value it would read as false.
                return at === -1
                  ? { key: entry, value: "true" }
                  : { key: entry.slice(0, at), value: entry.slice(at + 1) };
              }),
      );

    const createClone = Effect.fn("Git.clone.create")(function* (input: {
      readonly source: Git.Repository;
      readonly directory: AbsolutePath;
    }) {
      const { source, directory } = input;
      const remotes = yield* remoteNames(source);
      if (remotes.includes(CLONE_SOURCE_REMOTE))
        return yield* new Git.OperationError({
          operation: "create",
          directory: source.worktree,
          message:
            `the repository has a remote named ${CLONE_SOURCE_REMOTE}, which a clone needs for ` +
            `the repository itself: rename that remote, or use a worktree`,
        });
      // A source with no remote is the clone's origin: its branches are what the clone's work is
      // measured against and where a push goes. One with remotes keeps them, and is named apart.
      const sourceRemote = remotes.length === 0 ? "origin" : CLONE_SOURCE_REMOTE;
      const cloned = yield* run("create", source.worktree, [
        "clone",
        "--quiet",
        "--local",
        "--no-checkout",
        "--origin",
        sourceRemote,
        source.worktree,
        directory,
      ]);
      yield* expectOk(cloned, "create", directory, "git clone failed");

      const git = (args: readonly string[], fallback: string): Effect.Effect<void, Git.OperationError> =>
        Effect.flatMap(run("create", directory, args), (result) =>
          Effect.asVoid(expectOk(result, "create", directory, fallback)),
        );
      const finish = Effect.gen(function* () {
        // The branch `git clone` made for the source's HEAD is nobody's: a copy of a branch that
        // lives in the source, which would only go stale here. HEAD is left unborn for the caller.
        const initial = yield* run("create", directory, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
        if (initial.exitCode === 0 && initial.stdout.trim() !== "")
          yield* run("create", directory, ["update-ref", "-d", `refs/heads/${initial.stdout.trim()}`]);

        for (const { key, value } of yield* localConfig(source)) {
          if (copiesToClone(key)) yield* git(["config", "--local", "--add", key, value], "git config failed");
        }
        yield* git(["config", "--local", CLONE_SOURCE_KEY, source.worktree], "git config failed");
        if (remotes.length > 0) {
          // The remote refs as the source has them, so nothing here needs the network.
          yield* git(
            ["fetch", "--quiet", sourceRemote, "+refs/remotes/*:refs/remotes/*", "^refs/remotes/*/HEAD"],
            "git fetch failed",
          );
          for (const remote of remotes) {
            const head = yield* run("discover", source.worktree, [
              "symbolic-ref",
              "--quiet",
              `refs/remotes/${remote}/HEAD`,
            ]);
            if (head.exitCode === 0 && head.stdout.trim() !== "")
              yield* git(
                ["symbolic-ref", `refs/remotes/${remote}/HEAD`, head.stdout.trim()],
                "git symbolic-ref failed",
              );
          }
          // With the source beside them, a branch name is on more than one remote: `origin`'s is
          // the one a bare `git switch <name>` means.
          if (remotes.includes("origin"))
            yield* git(["config", "--local", "checkout.defaultRemote", "origin"], "git config failed");
        }
        const exclude = join(source.commonDirectory, "info", "exclude");
        if (
          yield* Effect.promise(() =>
            stat(exclude).then(
              () => true,
              () => false,
            ),
          )
        ) {
          yield* Effect.promise(async () => {
            await mkdir(join(directory, ".git", "info"), { recursive: true });
            await copyFile(exclude, join(directory, ".git", "info", "exclude"));
          });
        }
        const repository = yield* discover(directory);
        if (repository === undefined)
          return yield* new Git.OperationError({
            operation: "create",
            directory,
            message: "the clone could not be opened",
          });
        return { repository, sourceRemote } satisfies Git.CloneInfo;
      });
      // `git clone` made the directory (it refuses one that holds anything), so a clone that
      // cannot be finished is this call's to take away: a half-made one would block the retry.
      return yield* finish.pipe(
        Effect.onError(() => Effect.promise(() => rm(directory, { recursive: true, force: true }))),
      );
    });

    const cloneSourceOf = Effect.fn("Git.clone.sourceOf")(function* (input: {
      readonly clone: Git.Repository;
      readonly directory: AbsolutePath;
    }) {
      const refuse = (message: string): Git.OperationError =>
        new Git.OperationError({ operation: "remove", directory: input.directory, message });
      // `discover` answers for a directory anywhere inside a repository; a clone is only the top
      // of one Corvi cloned, whose `.git` is its own.
      const top = yield* Effect.sync(() => {
        try {
          return realpathSync(input.directory) === realpathSync(input.clone.worktree);
        } catch {
          return false;
        }
      });
      if (!top) return yield* refuse("not the top of a repository");
      if (input.clone.gitDirectory !== input.clone.commonDirectory)
        return yield* refuse("a linked worktree, not a clone");
      const result = yield* run("discover", input.clone.worktree, [
        "config",
        "--local",
        "--get",
        CLONE_SOURCE_KEY,
      ]);
      const path = result.exitCode === 0 ? result.stdout.replace(/[\r\n]+$/, "") : "";
      if (path === "") return yield* refuse("not a clone Corvi made");
      return AbsolutePath.make(path);
    });

    const returnBranches = Effect.fn("Git.clone.returnBranches")(function* (input: {
      readonly clone: Git.Repository;
      readonly source: Git.Repository;
    }) {
      const { clone, source } = input;
      const listed = yield* run("discover", clone.worktree, [
        "for-each-ref",
        "--format=%(objectname) %(refname:short)",
        "refs/heads",
      ]);
      yield* expectOk(listed, "discover", clone.worktree, "git for-each-ref failed");
      const returned: Git.ReturnedBranch[] = [];
      for (const line of listed.stdout.split("\n").filter(Boolean)) {
        const at = line.indexOf(" ");
        const sha = line.slice(0, at);
        const name = line.slice(at + 1);
        const ref = `refs/heads/${name}`;
        const there = yield* run("discover", source.worktree, ["rev-parse", "--verify", "--quiet", ref]);
        // The source's branch is at the clone's commit, or already past it: nothing to hand over.
        if (
          there.exitCode === 0 &&
          (there.stdout.trim() === sha ||
            (yield* run("discover", source.worktree, ["merge-base", "--is-ancestor", sha, ref])).exitCode ===
              0)
        ) {
          returned.push({ branch: name, as: name });
          continue;
        }
        // Not forced: the source's branch takes the clone's only when it is new there or behind.
        const plain = yield* run("checkout", source.worktree, [
          "fetch",
          "--quiet",
          clone.worktree,
          `${ref}:${ref}`,
        ]);
        if (plain.exitCode === 0) {
          returned.push({ branch: name, as: name });
          continue;
        }
        // The source's branch has commits of its own, or is checked out there: it stays as it is,
        // and the clone's commits are kept beside it.
        const kept = `corvi-kept/${name}-${sha.slice(0, 8)}`;
        const forced = yield* run("checkout", source.worktree, [
          "fetch",
          "--quiet",
          clone.worktree,
          `+${ref}:refs/heads/${kept}`,
        ]);
        yield* expectOk(forced, "checkout", source.worktree, `could not keep ${name} in the repository`);
        returned.push({ branch: name, as: kept });
      }
      // What the clone learned of the remotes since it was made, so the source can tell what
      // landed. Never forced and never fatal: a ref the source has moved further is left alone.
      const sourceRemote = (yield* remoteNames(clone)).includes(CLONE_SOURCE_REMOTE)
        ? CLONE_SOURCE_REMOTE
        : undefined;
      if (sourceRemote !== undefined)
        yield* run("checkout", source.worktree, [
          "fetch",
          "--quiet",
          clone.worktree,
          "refs/remotes/*:refs/remotes/*",
          `^refs/remotes/${sourceRemote}/*`,
          "^refs/remotes/*/HEAD",
        ]);
      return returned;
    });

    const removeClone = Effect.fn("Git.clone.remove")(function* (input: {
      readonly clone: Git.Repository;
      readonly directory: AbsolutePath;
    }) {
      // Asked again here, so nothing but a clone is ever deleted, whoever calls.
      yield* cloneSourceOf(input);
      yield* Effect.tryPromise({
        try: () => rm(input.directory, { recursive: true, force: true }),
        catch: (cause) =>
          new Git.OperationError({
            operation: "remove",
            directory: input.directory,
            message: `could not delete the clone: ${cause instanceof Error ? cause.message : String(cause)}`,
            cause,
          }),
      });
    });

    const listWorktrees = Effect.fn("Git.worktree.list")(function* (repository: Git.Repository) {
      const result = yield* run("discover", repository.worktree, ["worktree", "list", "--porcelain"]);
      yield* expectOk(result, "discover", repository.worktree, "git worktree list failed");
      return parseWorktreeList(result.stdout).map((entry): Git.WorktreeInfo => ({
        path: resolvePath(repository.worktree, entry.path),
        ...(entry.branch !== undefined ? { branch: entry.branch } : {}),
        ...(entry.head !== undefined ? { head: entry.head } : {}),
        main: entry.main,
        bare: entry.bare,
        prunable: entry.prunable,
      }));
    });

    const remove = Effect.fn("Git.worktree.remove")(function* (input: {
      readonly repository: Git.Repository;
      readonly directory: AbsolutePath;
      readonly force: boolean;
    }) {
      const result = yield* run("remove", input.repository.worktree, [
        "worktree",
        "remove",
        ...(input.force ? ["--force"] : []),
        input.directory,
      ]);
      yield* expectOk(result, "remove", input.directory, "git worktree remove failed");
    });

    const addWorktree = Effect.fn("Git.worktree.add")(function* (input: {
      readonly repository: Git.Repository;
      readonly directory: AbsolutePath;
      readonly branch: string;
      readonly base?: string;
      readonly create: boolean;
      readonly track?: string;
    }) {
      const args = input.track
        ? ["worktree", "add", "--track", "-b", input.branch, input.directory, input.track]
        : input.create
          ? [
              "-c",
              "branch.autoSetupMerge=false",
              "worktree",
              "add",
              "-b",
              input.branch,
              input.directory,
              ...(input.base ? [input.base] : []),
            ]
          : ["worktree", "add", input.directory, input.branch];
      const result = yield* run("create", input.repository.worktree, args);
      yield* expectOk(result, "create", input.directory, "git worktree add failed");
      const repository = yield* discover(input.directory);
      if (repository) {
        const attached = yield* branch(repository);
        if (attached === input.branch) return repository;
        return yield* new Git.OperationError({
          operation: "create",
          directory: input.directory,
          message: `created checkout is not attached to ${input.branch}`,
        });
      }
      return yield* new Git.OperationError({
        operation: "create",
        directory: input.directory,
        message: "created worktree could not be opened",
      });
    });

    return {
      repo: { discover, discoverTop, initialize, hasRemote, remoteUrl },
      history: {
        branch,
        head,
        latestCommit,
        branchExists,
        resolveExistingBranch,
        refExists,
        isAncestor,
        upstream,
        defaultRemoteBranch,
        defaultBranch,
        upstreamTip,
        upstreamCommits,
        countCommitsSince,
      },
      status: {
        workingTree: statusWorkingTree,
        branchStatus,
        changedPaths,
        inProgress,
        listedFiles,
        ignoredPaths,
        unrecoverablePaths,
      },
      move: { path: movePath },
      diff: { file: fileDiff },
      commit: { paths: commitPaths, everything: commitEverything },
      patch: { write: writePatch, applies: patchApplies, apply: applyPatch },
      integration: { proven: integrationProven },
      sync: {
        deleteBranch,
        fetchRemote,
        push,
        pullFastForward,
        mergeFastForwardOnly,
        switchToBranch,
        setUpstream,
      },
      clone: { create: createClone, sourceOf: cloneSourceOf, returnBranches, remove: removeClone },
      worktree: { list: listWorktrees, remove, add: addWorktree, discardChanges },
    };
  }),
);
