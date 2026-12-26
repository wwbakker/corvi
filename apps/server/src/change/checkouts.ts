/**
 * Change checkout facts, worktree inspection, branch resolution, change-directory symlinks, and
 * removal safety/execution over `@corvi/repositories` and the request's `Shell` seam.
 */
import { basename, dirname, join, resolve } from "node:path";
import { lstat, readFile, stat, symlink, unlink } from "node:fs/promises";
import { Effect } from "effect";

import type { Change, CheckoutSpec } from "@corvi/changes/record";
import { effectiveBranchOf, specFor, targetOf } from "@corvi/changes/record";
import { freshnessTargetOf } from "@corvi/changes/rules";
import type { BadRequestError, CliError } from "@corvi/contracts/errors";
import { parseStatus, parseWorktrees, type ExistingBranch } from "@corvi/repositories";
import { shOrThrow } from "../capabilities/shell.ts";
import { fs, messageOf, shSoft } from "../capabilities/effect/support.ts";
import { changeDir } from "./server/store.ts";
import { CheckoutRemovalFailed } from "./errors.ts";
import { preserveCheckoutExtensionLinks } from "./server/extensions.ts";
import { isCloneCheckout } from "@corvi/contracts/changes";
import { existingBranch, refInCheckout, removalSafety, removeCloneAt } from "./repositories-layer.ts";

/** One worktree, as dashboard and checkout readers inspect it. */
export type WorktreeEntry = {
  branch: string;
  path: string;
  working_tree?: {
    staged?: boolean;
    modified?: boolean;
    untracked?: boolean;
    diff?: { added?: number; deleted?: number };
  };
  remote?: { name?: string; branch?: string; ahead?: number; behind?: number } | null;
  base_state?: { own: number; behind: number; base: string };
  main_state?: string;
  is_main?: boolean;
};

/** An existing branch resolved once for a read. */
export type ResolvedBranch = { readonly selected: ExistingBranch | undefined };

/** Where this change's worktree for `repo` lives: inside the change directory, named after the
 * repository. */
export const worktreePath = (change: Change, repo: string): string => join(changeDir(change), basename(repo));

export const findWorktree = (entries: WorktreeEntry[], branch: string): WorktreeEntry | undefined =>
  entries.find((e) => e.branch === branch);

const cherryInMain = (repo: string, branch: string, base: string): Effect.Effect<boolean> =>
  Effect.gen(function* () {
    const cherry = yield* shSoft(["git", "cherry", base, branch], repo);
    if (cherry.code !== 0) return false;
    const marks = cherry.stdout.split("\n").filter(Boolean);
    return marks.length > 0 && marks.every((line) => line.startsWith("- "));
  });

const cheaplyIntegrated = (repo: string, branch: string, base: string): Effect.Effect<boolean | undefined> =>
  Effect.gen(function* () {
    const raw = (yield* shSoft(["git", "rev-list", "--count", `${base}..${branch}`], repo)).stdout.trim();
    if (!/^\d+$/.test(raw)) return undefined;
    if (Number(raw) === 0) return true;
    return yield* cherryInMain(repo, branch, base);
  });

/** Whether `branch` adds nothing to `base`, by the cheap proofs alone (ancestry + cherry). `repo`
 * is where the branch is: a change's clone has `base` under the name `refInCheckout` gives it. */
export const contentInMain = (
  repo: string,
  branch: string,
  base: string | undefined,
): Effect.Effect<boolean> =>
  base
    ? Effect.flatMap(refInCheckout(repo, base), (ref) =>
        Effect.map(cheaplyIntegrated(repo, branch, ref), (proof) => proof === true),
      )
    : Effect.succeed(false);

const mergeAddsNothing = (repo: string, branch: string, base: string): Effect.Effect<boolean> =>
  Effect.gen(function* () {
    const merged = yield* shSoft(["git", "merge-tree", "--write-tree", base, branch], repo);
    if (merged.code !== 0) return false;
    const tree = merged.stdout.split("\n")[0]?.trim();
    const target = (yield* shSoft(["git", "rev-parse", `${base}^{tree}`], repo)).stdout.trim();
    return Boolean(tree && target && tree === target);
  });

const integratedCache = new Map<string, { base: string; branch: string; answer: boolean }>();

const tipPair = (
  repo: string,
  base: string,
  branch: string,
): Effect.Effect<{ base: string; branch: string } | undefined> =>
  Effect.map(shSoft(["git", "rev-parse", base, branch], repo), (r) => {
    const [baseSha, branchSha] = r.stdout.split("\n").map((line) => line.trim());
    return r.code === 0 && baseSha && branchSha ? { base: baseSha, branch: branchSha } : undefined;
  });

/** Whether `branch` adds nothing to `base`, including simulated merge for multi-commit squashes. */
export const integrated = (repo: string, branch: string, base: string): Effect.Effect<boolean> =>
  Effect.gen(function* () {
    const cheap = yield* cheaplyIntegrated(repo, branch, base);
    if (cheap === true) return true;
    const key = `${repo}\0${branch}`;
    const tips = yield* tipPair(repo, base, branch);
    const known = integratedCache.get(key);
    if (tips && known && known.base === tips.base && known.branch === tips.branch) {
      return known.answer;
    }
    const answer = yield* mergeAddsNothing(repo, branch, base);
    if (tips) integratedCache.set(key, { base: tips.base, branch: tips.branch, answer });
    return answer;
  });

export const currentBranch = (repo: string): Effect.Effect<string> =>
  Effect.map(shSoft(["git", "rev-parse", "--abbrev-ref", "HEAD"], repo), (r) => r.stdout);

export const isDirty = (repo: string): Effect.Effect<boolean> =>
  Effect.map(shSoft(["git", "status", "--porcelain"], repo), (r) => r.stdout !== "");

export const isInPlace = (change: Change, repo: string): boolean =>
  specFor(change, repo)?.location === "original";

export const branchNameOf = (
  change: Change,
  repo: string,
  spec: CheckoutSpec | undefined = specFor(change, repo),
  resolved?: ResolvedBranch,
): Effect.Effect<string | undefined> => {
  if (spec?.branch.kind === "existing")
    return Effect.map(
      resolved ? Effect.succeed(resolved.selected) : existingBranchFor(change, repo, spec.branch.name),
      (selected) => selected?.branch,
    );
  const effective = effectiveBranchOf(change.branch, spec?.branch ?? { kind: "change" });
  return effective._tag === "Recorded" ? Effect.succeed(effective.name) : currentBranch(repo);
};

const baseDivergence = (
  path: string,
  base: string,
  branch: string,
): Effect.Effect<{ own: number; behind: number; base: string } | undefined> =>
  Effect.gen(function* () {
    const counted = yield* shSoft(
      ["git", "rev-list", "--left-right", "--count", `${base}...${branch}`],
      path,
    );
    if (counted.code !== 0) return undefined;
    const [behind = NaN, own = NaN] = counted.stdout.trim().split(/\s+/).map(Number);
    if (!Number.isFinite(behind) || !Number.isFinite(own)) return undefined;
    return { own, behind, base };
  });

const defaultBranches = new Map<string, Effect.Effect<string | undefined>>();

const askDefaultBranch = (repo: string): Effect.Effect<string | undefined, CliError> =>
  Effect.gen(function* () {
    if (!(yield* shSoft(["git", "remote"], repo)).stdout) return undefined;
    const read = (): Effect.Effect<string | undefined> =>
      Effect.map(
        shSoft(["git", "symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"], repo),
        (r) => (r.code === 0 && r.stdout ? r.stdout : undefined),
      );
    const known = yield* read();
    if (known) return known;
    yield* shSoft(["git", "remote", "set-head", "origin", "-a"], repo);
    return (yield* read()) ?? "origin/main";
  });

const memoizeByRepo = <A>(
  cache: Map<string, Effect.Effect<A>>,
  repo: string,
  ask: Effect.Effect<A>,
  keep: (answer: A) => boolean,
): Effect.Effect<A> =>
  Effect.suspend(() => {
    const known = cache.get(repo);
    if (known) return known;
    const asking = Effect.runSync(
      Effect.cached(
        ask.pipe(
          Effect.tap((answer) =>
            Effect.sync(() => {
              if (!keep(answer)) cache.delete(repo);
            }),
          ),
        ),
      ),
    );
    cache.set(repo, asking);
    return asking;
  });

export const remoteDefaultBranch = (repo: string): Effect.Effect<string | undefined> =>
  memoizeByRepo(
    defaultBranches,
    repo,
    askDefaultBranch(repo).pipe(Effect.orElseSucceed(() => undefined)),
    (found) => found !== undefined,
  );

const localDefaultBranches = new Map<string, Effect.Effect<string | undefined>>();

const askLocalDefaultBranch = (repo: string): Effect.Effect<string | undefined> =>
  Effect.gen(function* () {
    for (const name of ["main", "master"]) {
      const found = yield* shSoft(["git", "show-ref", "--verify", "--quiet", `refs/heads/${name}`], repo);
      if (found.code === 0) return name;
    }
    return undefined;
  });

const localDefaultBranch = (repo: string): Effect.Effect<string | undefined> =>
  memoizeByRepo(localDefaultBranches, repo, askLocalDefaultBranch(repo), (found) => found !== undefined);

export const defaultBranch = (repo: string): Effect.Effect<string | undefined> =>
  Effect.gen(function* () {
    const remote = yield* remoteDefaultBranch(repo);
    return remote ?? (yield* localDefaultBranch(repo));
  });

const policyDefaultBranches = new Map<string, Effect.Effect<string | undefined>>();

const askPolicyDefaultBranch = (repo: string): Effect.Effect<string | undefined> =>
  Effect.gen(function* () {
    const head = yield* shSoft(["git", "symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"], repo);
    const prefix = "refs/remotes/origin/";
    const ref = head.code === 0 ? head.stdout.trim() : "";
    if (ref.startsWith(prefix)) return `origin/${ref.slice(prefix.length)}`;
    return yield* askLocalDefaultBranch(repo);
  });

const policyDefaultBranch = (repo: string): Effect.Effect<string | undefined> =>
  memoizeByRepo(
    policyDefaultBranches,
    repo,
    askPolicyDefaultBranch(repo),
    (found) => found !== undefined && found.startsWith("origin/"),
  );

/** The ref this change's work in `repo` is measured from, as its checkout has it: the base the
 * change chose, or the default branch where git knows the change's branch (`gitHomeFor`). */
export const baseFor = (change: Change, repo: string): Effect.Effect<string | undefined> =>
  Effect.gen(function* () {
    const home = yield* gitHomeFor(change, repo);
    const base = specFor(change, repo)?.base ?? (yield* defaultBranch(home));
    return base !== undefined && home !== repo ? yield* refInCheckout(home, base) : base;
  });

/** What the change's work in `repo` merges into, named as the change's record names it (a pull
 * request's base is taken from it): git reads it in a clone through `refInCheckout`. */
export const targetFor = (change: Change, repo: string): Effect.Effect<string | undefined> =>
  Effect.gen(function* () {
    const spec = specFor(change, repo);
    const chosen = spec ? targetOf(spec) : undefined;
    return chosen ?? (yield* defaultBranch(yield* gitHomeFor(change, repo)));
  });

const landingRefIn = (home: string, spec: CheckoutSpec | undefined): Effect.Effect<string | undefined> =>
  Effect.suspend(() => {
    const chosen = spec ? targetOf(spec) : undefined;
    return chosen !== undefined ? Effect.succeed(chosen) : policyDefaultBranch(home);
  });

const refreshTargetIn = (
  home: string,
  spec: CheckoutSpec | undefined,
  resolved?: ResolvedBranch,
): Effect.Effect<string | undefined> =>
  Effect.gen(function* () {
    if (spec === undefined) return undefined;
    const existingRemoteRef =
      spec.branch.kind === "existing"
        ? (resolved ? resolved.selected : yield* existingBranch(home, spec.branch.name))?.remoteRef
        : undefined;
    const def =
      spec.branch.kind === "change" && spec.base === undefined ? yield* policyDefaultBranch(home) : undefined;
    return freshnessTargetOf({
      branch: spec.branch,
      base: spec.base,
      existingRemoteRef,
      defaultBranch: def,
    });
  });

/** The branch a change's checkout was made on, when it is an existing one, as it resolves now
 * where git knows the change's branch (`gitHomeFor`). */
const selectionIn = (
  home: string,
  spec: CheckoutSpec | undefined,
): Effect.Effect<ResolvedBranch | undefined> =>
  spec?.branch.kind === "existing"
    ? Effect.map(existingBranch(home, spec.branch.name), (selected) => ({ selected }))
    : Effect.succeed(undefined);

/** An existing branch a change's spec names for `repo`, as it resolves where git knows the change's
 * branch: in a clone the branch is the clone's, whatever the source has done with its own since. */
export const existingBranchFor = (
  change: Change,
  repo: string,
  name: string,
): Effect.Effect<ExistingBranch | undefined> =>
  Effect.flatMap(gitHomeFor(change, repo), (home) => existingBranch(home, name));

/** The clone this change has of `repo`, when it is there and on a branch: a directory with a `.git`
 * of its own at the worktree's place. The source repository knows nothing of it, so it is found
 * where it was made. */
const cloneAt = (path: string): Effect.Effect<ReturnType<typeof parseWorktrees>[number] | undefined> =>
  Effect.gen(function* () {
    const own = yield* fs(() =>
      lstat(join(path, ".git")).then(
        (found) => found.isDirectory(),
        () => false,
      ),
    );
    if (!own) return undefined;
    const head = yield* shSoft(["git", "symbolic-ref", "--quiet", "--short", "HEAD"], path);
    const branch = head.code === 0 ? head.stdout.trim() : "";
    return branch === "" ? undefined : { path, branch };
  });

/** Where git has this change's branch in `repo` checked out, with nothing read of what is in it. */
const worktreeFor = (
  change: Change,
  repo: string,
  spec: CheckoutSpec | undefined,
  selection: ResolvedBranch | undefined,
): Effect.Effect<ReturnType<typeof parseWorktrees>[number] | undefined> =>
  Effect.gen(function* () {
    if (spec !== undefined && isCloneCheckout(spec)) {
      // As with a worktree, a clone that was switched to another branch is not this change's
      // checkout of its branch.
      const clone = yield* cloneAt(worktreePath(change, repo));
      const expected = yield* branchNameOf(change, repo, spec, selection);
      return clone !== undefined && clone.branch === expected ? clone : undefined;
    }
    const worktrees = parseWorktrees(
      (yield* shSoft(["git", "worktree", "list", "--porcelain"], repo)).stdout,
    );
    const branch = yield* branchNameOf(change, repo, spec, selection);
    return branch ? worktrees.find((w) => w.branch === branch) : undefined;
  });

/** The worktree holding this change's branch in `repo`, with working-tree, remote and freshness
 * facts. Undefined when the change has no worktree there. */
export const entryFor = (
  change: Change,
  repo: string,
  resolved?: ResolvedBranch,
): Effect.Effect<WorktreeEntry | undefined> =>
  Effect.gen(function* () {
    const spec = specFor(change, repo);
    // A clone's branch is in the clone, and so are the refs it is found by and proven against.
    const home = yield* gitHomeFor(change, repo);
    const selection: ResolvedBranch | undefined =
      spec?.branch.kind === "existing" && resolved ? resolved : yield* selectionIn(home, spec);
    const found = yield* worktreeFor(change, repo, spec, selection);
    if (!found) return undefined;

    // The change names its refs as the source repository has them; a clone reads them as its own.
    const here = (ref: string | undefined): Effect.Effect<string | undefined> =>
      ref !== undefined && home !== repo ? refInCheckout(home, ref) : Effect.succeed(ref);
    const [status, target, freshnessTarget] = yield* Effect.all([
      shSoft(["git", "status", "--porcelain=v2", "--branch"], found.path),
      landingRefIn(home, spec),
      Effect.flatMap(refreshTargetIn(home, spec, selection), here),
    ]);
    const tree = parseStatus(status.stdout);
    const ownRefs = new Set([found.branch, `origin/${found.branch}`, selection?.selected?.remoteRef]);
    const provesSomething = target !== undefined && !ownRefs.has(target);
    const landing = provesSomething ? yield* here(target) : undefined;
    const proven = landing !== undefined ? yield* cheaplyIntegrated(home, found.branch, landing) : undefined;
    const base_state = freshnessTarget
      ? yield* baseDivergence(found.path, freshnessTarget, found.branch)
      : undefined;
    return {
      branch: found.branch,
      path: found.path,
      working_tree: { staged: tree.staged, modified: tree.modified, untracked: tree.untracked },
      remote: tree.upstream ? { branch: tree.upstream, ahead: tree.ahead, behind: tree.behind } : null,
      ...(base_state ? { base_state } : {}),
      main_state: proven === undefined ? undefined : proven ? "integrated" : "diverged",
      is_main: found.path === repo,
    };
  });

/** Absolute path of this change's checkout of `repo`, or undefined when absent. Every read of a
 * checkout's file asks, so it looks at no status, branch or divergence (`entryFor` does). */
export const checkoutFor = (change: Change, repo: string): Effect.Effect<string | undefined> =>
  Effect.gen(function* () {
    const spec = specFor(change, repo);
    // Only a named existing branch is resolved, so only it asks where git knows the branch.
    const selection =
      spec?.branch.kind === "existing"
        ? yield* selectionIn(yield* gitHomeFor(change, repo), spec)
        : undefined;
    return (yield* worktreeFor(change, repo, spec, selection))?.path;
  });

/** Symlink an in-place repository into the change directory so the directory shows every repo. */
export const browseRepo = (change: Change, repo: string): Effect.Effect<void> =>
  Effect.gen(function* () {
    const path = worktreePath(change, repo);
    if (
      yield* fs(() =>
        lstat(path).then(
          () => true,
          () => false,
        ),
      )
    )
      return;
    yield* fs(() => symlink(repo, path)).pipe(
      Effect.catchDefect((e) =>
        Effect.sync(() => console.error(`could not link ${repo} into ${changeDir(change)}:`, messageOf(e))),
      ),
    );
  });

/** Remove a repository symlink from the change directory without touching the repository itself. */
export const unlinkRepo = (change: Change, repo: string): Effect.Effect<void> =>
  Effect.gen(function* () {
    const path = worktreePath(change, repo);
    const linked = yield* fs(() =>
      lstat(path).then(
        (s) => s.isSymbolicLink(),
        () => false,
      ),
    );
    if (linked)
      yield* fs(() =>
        unlink(path).then(
          () => true,
          (error: NodeJS.ErrnoException) => {
            if (error.code !== "ENOENT") console.error(`could not unlink ${path}:`, messageOf(error));
            return false;
          },
        ),
      );
  });

/** Work a removal would throw away. */
export type Unsafe = { kind: "dirty" | "untracked" | "unpushed"; text: string };

/** What removing this change's checkout of `repo` would destroy, via `Repositories.assessRemoval`. */
export const unsafeToRemove = (change: Change, repo: string): Effect.Effect<Unsafe | undefined> =>
  Effect.gen(function* () {
    const path = yield* checkoutFor(change, repo);
    if (!path) return undefined;
    const branch = yield* branchNameOf(change, repo);
    const assessed = yield* removalSafety(path, branch).pipe(Effect.result);
    if (assessed._tag === "Failure")
      return { kind: "dirty", text: assessed.failure.message } satisfies Unsafe;
    const assessment = assessed.success;
    if (assessment._tag === "Safe") return undefined;
    const text = assessment.reasons.map((reason) => reason.text).join("; ");
    if (assessment._tag === "Unsafe") return { kind: "dirty", text } satisfies Unsafe;
    return {
      kind: assessment.reasons.some((reason) => reason.code === "untracked") ? "untracked" : "unpushed",
      text,
    } satisfies Unsafe;
  });

/** The repositories of a change paired with what a removal would destroy. */
export const repoStates = (
  change: Change,
): Effect.Effect<(CheckoutSpec & { name: string; unsafe?: Unsafe })[]> =>
  Effect.forEach(
    change.checkouts ?? [],
    (spec) =>
      Effect.gen(function* () {
        return {
          ...spec,
          name: basename(spec.path),
          unsafe: yield* unsafeToRemove(change, spec.path),
        };
      }),
    { concurrency: "unbounded" },
  );

/** Where git knows this change's branch for `repo` and the remote refs it is measured against:
 * the change's clone, which has its own, or the source repository, whose refs a worktree shares.
 * A clone that is not there answers the source, where its branch is once it was returned. */
export const gitHomeFor = (change: Change, repo: string): Effect.Effect<string> =>
  Effect.gen(function* () {
    const spec = specFor(change, repo);
    if (spec === undefined || !isCloneCheckout(spec)) return repo;
    return (yield* cloneAt(worktreePath(change, repo)))?.path ?? repo;
  });

/** Whether the folder at `path` is there but certainly no checkout any more: its `.git` is gone, or is
 * the link of a worktree the source repository no longer has. Read from the folder and not asked of
 * git, whose failure could mean anything: whatever cannot be read counts as a checkout, since a clone
 * can hold the only copy of commits. */
const isNoCheckout = (path: string): Effect.Effect<boolean> =>
  Effect.tryPromise(async () => {
    const missing = (at: string): Promise<boolean> =>
      lstat(at).then(
        () => false,
        (error: NodeJS.ErrnoException) => error.code === "ENOENT",
      );
    if (await missing(path)) return false;
    const link = join(path, ".git");
    if (await missing(link)) return true;
    // A clone's `.git` is a folder, which this fails to read: it is still there, so still a checkout.
    const target = /^gitdir: ([^\r\n]+)/.exec(await readFile(link, "utf8"))?.[1];
    if (target === undefined) return false;
    // `<source>/.git/worktrees/<name>`: a source that is not there says nothing about the worktree.
    const own = resolve(path, target);
    if (basename(dirname(own)) !== "worktrees" || !(await missing(own))) return false;
    return (await stat(dirname(dirname(own)))).isDirectory();
  }).pipe(Effect.orElseSucceed(() => false));

/** Drop a checkout: unlink an in-place repository, or remove a linked worktree or a clone and
 * delete its Corvi-created branch when its content is provably in the default branch. A clone's
 * branches are put into the source repository before it goes. A global agent
 * extension linked into the worktree is repointed first (`preserveCheckoutExtensionLinks`); the
 * answer is what that said — a repoint, or a link a development instance leaves to dangle — one
 * sentence each, named by the checkout, for the caller's result. A removal that fails after that
 * fails with the notes (`CheckoutRemovalFailed`): the links were seen to either way. It names the
 * folder when only remains of the checkout are left. */
export const removeWorktree = (
  change: Change,
  repo: string,
): Effect.Effect<readonly string[], CliError | BadRequestError | CheckoutRemovalFailed> =>
  Effect.gen(function* () {
    const spec = specFor(change, repo);
    if (spec?.location === "original") {
      yield* unlinkRepo(change, repo);
      return [];
    }
    const path = yield* checkoutFor(change, repo);
    if (!path) {
      yield* unlinkRepo(change, repo);
      return [];
    }
    const notes = (yield* preserveCheckoutExtensionLinks(path)).map((note) => `${basename(path)}: ${note}`);
    const removal: Effect.Effect<unknown, { readonly message: string }> =
      spec !== undefined && isCloneCheckout(spec)
        ? removeCloneAt(path)
        : shOrThrow(["git", "worktree", "remove", "--force", path], repo);
    yield* removal.pipe(
      Effect.catch((error) =>
        Effect.flatMap(isNoCheckout(path), (gone) =>
          Effect.fail(
            new CheckoutRemovalFailed({ message: error.message, notes, ...(gone ? { remains: path } : {}) }),
          ),
        ),
      ),
    );
    if (spec?.branch.kind !== "change") return notes;
    const base = yield* defaultBranch(repo);
    if (base && (yield* integrated(repo, change.branch, base))) {
      yield* shSoft(["git", "branch", "-D", change.branch], repo);
    }
    return notes;
  });
