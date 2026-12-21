/** The change's checkout operations — the one server-side entry over the workflow's policy.
 *
 * The checkout work itself (fetch, provision, fast-forward-only) is the `ChangeWork` policy, and
 * this module gives it the presence the change directory needs around it: a browse link left at
 * a worktree's destination is dropped before, the configured tooling is copied and the in-place
 * links restored after. Creation, the repository list's edit and the row's own actions all
 * arrive here, so they cannot disagree about what a checkout is. Reads and removal live in
 * `./checkouts.ts`; this module never sits in its import chain, so nothing cycles.
 */
import { remoteHomeOf } from "../workers/server/homes.ts";
import { basename } from "node:path";
import { Effect } from "effect";

import { ChangeId } from "@corvi/contracts/changes";
import { BadRequestError, DecodeError, type CliError } from "@corvi/contracts/errors";
import type {
  ChangeConflict,
  ChangeFormatTooNew,
  ChangeNotFound,
  ChangeStoreError,
  RepositoryNotFound,
  RepositoryStoreError,
} from "@corvi/changes/errors";
import { repositoryFromSpec } from "@corvi/changes/rules";
import { specFor } from "@corvi/changes/record";
import {
  ChangeWork,
  describeCheckout,
  withCheckoutLock,
  type CheckoutOutcome,
  type RefreshReport,
} from "@corvi/workflows";
import { shOrThrow } from "../capabilities/shell.ts";
import { copyTooling } from "../capabilities/os.ts";
import {
  checkoutSpecProblem,
  duplicateRepoNames,
  type Change,
  type CheckoutSpec,
  type ProvisionResult,
} from "@corvi/changes/record";
import { runtimeConfig } from "../workspace/server/index.ts";
import {
  browseRepo,
  checkoutFor,
  removeWorktree,
  unlinkRepo,
  unsafeToRemove,
  worktreePath,
} from "./checkouts.ts";
import { FAST_FORWARD, openers } from "../integrations/git/card.ts";
import { changeWorkLayer } from "./lifecycle-layer.ts";
import { changePairs, writeChangeAt } from "./server/store.ts";

/** What one repository's freshness step reported: advanced (fast-forward only), current,
 * left alone with git's own reason, a fetch that would not answer, or nothing to refresh. */
export type RefreshOutcome = {
  readonly repositoryId: string;
  readonly directoryName: string;
  readonly state: "advanced" | "current" | "left-alone" | "fetch-failed" | "none";
  readonly detail?: string;
};

/** What a checkout run reported back: the integration-level provisioning results, the
 * per-repository freshness outcomes, and the paths of the repositories whose checkout succeeded —
 * where `onCreate` scripts may run, whatever happened to the others. */
export type ProvisionRun = {
  readonly provision: readonly ProvisionResult[];
  readonly refresh: readonly RefreshOutcome[];
  readonly checkedOut: readonly string[];
};

/** What can fail around the checkout work itself: the record's own store truths. A repository's
 * checkout problem is never here — those are reported per repository, in the run. */
export type CheckoutRunError =
  ChangeFormatTooNew | ChangeNotFound | ChangeStoreError | RepositoryNotFound | RepositoryStoreError;

// Pure and synchronous: nothing for an Effect to wrap.
const refreshStateOf = (refresh: RefreshReport): RefreshOutcome["state"] => {
  switch (refresh._tag) {
    case "Advanced":
      return "advanced";
    case "Current":
      return "current";
    case "LeftAlone":
      return "left-alone";
    case "FetchFailed":
      return "fetch-failed";
    case "None":
      return "none";
  }
};

// Pure and synchronous: nothing for an Effect to wrap.
const refreshDetailOf = (refresh: RefreshReport): string | undefined => {
  switch (refresh._tag) {
    case "Advanced":
      return `to ${refresh.to}`;
    case "LeftAlone":
    case "FetchFailed":
    case "None":
      return refresh.reason;
    case "Current":
      return undefined;
  }
};

const refreshOutcomeOf = (report: CheckoutOutcome): RefreshOutcome => {
  const detail = refreshDetailOf(report.refresh);
  return {
    repositoryId: report.repository.repositoryId,
    directoryName: report.repository.directoryName,
    state: refreshStateOf(report.refresh),
    ...(detail ? { detail } : {}),
  };
};

/**
 * The presence a checkout run starts from: a browse link left at a worktree's destination goes
 * first. Following one would make git discover the source repository through it and read the
 * destination as the checkout the run is about to create — exactly the "agent on the main
 * worktree" failure this replaces.
 */
export const prepareCheckouts = (change: Change, specs: readonly CheckoutSpec[]): Effect.Effect<void> =>
  Effect.forEach(
    specs.filter((spec) => spec.location === "new"),
    (spec) => unlinkRepo(change, spec.path),
    { concurrency: 1, discard: true },
  );

/** The presence a checkout run leaves: the configured tooling copied into each worktree (never
 * fatal — the worktree is the thing that was asked for), the in-place links restored, and the
 * reports built. */
export const finishCheckouts = (
  change: Change,
  reports: readonly CheckoutOutcome[],
): Effect.Effect<ProvisionRun> =>
  Effect.gen(function* () {
    for (const report of reports) {
      const source = report.repository.originalLocation;
      if (report.repository.location === "original") {
        yield* browseRepo(change, source);
        continue;
      }
      if (report.error || runtimeConfig().worktreeCopy.length === 0) continue;
      // Idempotent: existing destination settings are left alone, so a run that only refreshed
      // an existing worktree copies nothing over it.
      yield* copyTooling(source, worktreePath(change, source), runtimeConfig().worktreeCopy).pipe(
        Effect.catch((error) =>
          Effect.sync(() => console.error(`could not copy tooling into ${report.checkoutLocation}:`, error)),
        ),
      );
    }

    const failures = reports.filter((report) => report.error);
    const provision: readonly ProvisionResult[] = failures.length
      ? failures.map((report) => ({
          integration: "git",
          ok: false,
          error: `${report.repository.directoryName}: ${describeCheckout(report)}`,
        }))
      : [{ integration: "git", ok: true }];
    return {
      provision,
      refresh: reports.map(refreshOutcomeOf),
      checkedOut: reports
        .filter((report) => !report.error)
        .map((report) => report.repository.originalLocation),
    };
  });

/**
 * Give the selected repositories their checkouts through the one policy: a worktree on the
 * change's branch, the repository's own checkout switched, or the checkout adopted as it is.
 * Without `paths` every repository runs (one journal entry each); with them, just those — a
 * repository edit provisioning what it added, the row's action retrying one.
 *
 * The record was written first and survives a failing repository: what stops is that
 * repository's checkout, reported per repository so it can be addressed and retried. The whole
 * run — presence, checkouts, reports — is one per-change critical section.
 */
export const provisionRepositories = (
  change: Change,
  paths?: readonly string[],
): Effect.Effect<ProvisionRun, CheckoutRunError> =>
  withCheckoutLock(
    ChangeId.make(change.id),
    runCheckouts(change, paths).pipe(Effect.provide(changeWorkLayer(changePairs()))),
  );

/** The checkout work without the lock, for the operations that hold it across more than this:
 * a repository edit tears down and provisions in one section. */
const runCheckouts = (
  change: Change,
  paths?: readonly string[],
): Effect.Effect<ProvisionRun, CheckoutRunError, ChangeWork> =>
  Effect.gen(function* () {
    const work = yield* ChangeWork;
    const wanted = new Set(paths);
    const specs = (change.checkouts ?? []).filter((spec) => paths === undefined || wanted.has(spec.path));
    yield* prepareCheckouts(change, specs);

    const reports: CheckoutOutcome[] = [];
    if (paths === undefined) {
      reports.push(...(yield* work.provisionChange(ChangeId.make(change.id))));
    } else {
      for (const spec of specs) {
        const link = repositoryFromSpec(ChangeId.make(change.id), spec);
        reports.push(yield* work.provisionRepository(link.changeId, link.repositoryId));
      }
    }
    return yield* finishCheckouts(change, reports);
  });

/**
 * Apply a new checkout list in one go: everything added gets its checkout, everything dropped
 * loses one. Nothing is destroyed without a word: changed tracked files in a worktree that would
 * be removed are the one refusal — that work would be lost — and every other removal is a
 * question the caller confirms or abandons.
 *
 * The list may be emptied. A change with no repositories is not much of a change, but it is a
 * step on the way to one: taking a repository out and putting it back is how you get a fresh
 * worktree when the one you have is beyond saving, and refusing the middle of that made the whole
 * thing impossible. The protections that matter — uncommitted work, unpushed commits — are per
 * repository and still apply.
 */
export type SetReposResult =
  | {
      readonly _tag: "Done";
      readonly change: Change;
      readonly provision: readonly ProvisionResult[];
      readonly refresh: readonly RefreshOutcome[];
      /** What removing the departing checkouts said along the way: a global agent extension
       * repointed away from one, or left to dangle. One sentence each. */
      readonly notes: readonly string[];
      /** The repositories this edit gave a checkout — added, or changed and so made again: the
       * ones whose `onCreate` scripts run. */
      readonly checkedOut: readonly string[];
    }
  | { readonly _tag: "NeedsForce"; readonly needsForce: string[]; readonly reasons: ForceReason[] };

/** One thing a removal would throw away, said about the repository it is in: what a force
 * question shows, so the user sees the files and commits rather than only a name. */
export type ForceReason = { readonly repository: string; readonly text: string };

// Pure and synchronous: nothing for an Effect to wrap.
const sameSpec = (a: CheckoutSpec, b: CheckoutSpec): boolean =>
  a.path === b.path &&
  a.location === b.location &&
  // Only a checkout Corvi owns has a kind, and one that names none is a worktree.
  (a.location !== "new" || (a.kind ?? "worktree") === (b.kind ?? "worktree")) &&
  a.branch.kind === b.branch.kind &&
  (a.branch.kind === "existing" && b.branch.kind === "existing" ? a.branch.name === b.branch.name : true) &&
  (a.base ?? "") === (b.base ?? "") &&
  (a.target ?? "") === (b.target ?? "");

export const setRepos = (
  change: Change,
  specs: CheckoutSpec[],
  force = false,
): Effect.Effect<
  SetReposResult,
  CliError | BadRequestError | ChangeConflict | DecodeError | CheckoutRunError
> =>
  Effect.gen(function* () {
    // Its checkouts are on another machine: adding or removing one here would act on the
    // server's older copy.
    if (remoteHomeOf(change.id) !== undefined)
      return yield* new BadRequestError({
        message:
          "the change's checkouts are on a worker of another machine: end its sessions there (the checkouts then come back by themselves), and change the repositories after that",
      });
    // Whitespace is nothing, and the same path twice is a double click rather than two
    // repositories: the first mention wins.
    const wanted = [
      ...new Map(
        specs.map((spec) => ({ ...spec, path: spec.path.trim() })).map((spec) => [spec.path, spec] as const),
      ).values(),
    ].filter((spec) => spec.path);
    for (const spec of wanted) {
      const problem = checkoutSpecProblem(spec);
      if (problem) return yield* new BadRequestError({ message: problem });
    }
    // Every repository is filed in the change directory under its own name, so two paths with the
    // same name would collide there — a worktree on top of a worktree, or two browse links.
    const duplicate = duplicateRepoNames(wanted.map((spec) => spec.path));
    if (duplicate.length) {
      return yield* new BadRequestError({
        message:
          `two repositories share the name ${duplicate.join(", ")}: Corvi files each repository ` +
          `under its own name in the change directory`,
      });
    }
    const current = change.checkouts ?? [];
    const wantedByPath = new Map(wanted.map((spec) => [spec.path, spec]));
    const currentByPath = new Map(current.map((spec) => [spec.path, spec]));
    // A row whose spec changed is set up again the new way, and whatever it leaves is torn
    // down: the existing worktree or checkout is as wrong as a repository that was dropped.
    const teardown = current.filter((spec) => {
      const next = wantedByPath.get(spec.path);
      return next === undefined || !sameSpec(spec, next);
    });
    const setup = wanted.filter((spec) => {
      const prior = currentByPath.get(spec.path);
      return prior === undefined || !sameSpec(prior, spec);
    });

    // What leaving behind is worth asking about. A worktree goes, its branch stays unless its
    // work is proven landed; a checkout used where it is is left exactly as it stands. So the
    // question is the same for both — the only refusal is destroying changes to tracked files.
    // Untracked files are asked about: they are mostly what a local run leaves behind.
    const questions: ForceReason[] = [];
    const lost: string[] = [];
    for (const spec of teardown) {
      const unsafe = yield* unsafeToRemove(change, spec.path);
      if (!unsafe) continue;
      if (unsafe.kind === "dirty" && spec.location === "new")
        lost.push(`${basename(spec.path)}: ${unsafe.text}`);
      else questions.push({ repository: basename(spec.path), text: unsafe.text });
    }
    if (lost.length) {
      return yield* new BadRequestError({
        message: `${lost.join("; ")} — revert or commit them first`,
      });
    }
    if (questions.length && !force) {
      return {
        _tag: "NeedsForce",
        needsForce: questions.map((question) => question.repository),
        reasons: questions,
      } satisfies SetReposResult;
    }

    // Teardown, record write and the checkout run are one per-change critical section: a
    // creation racing this edit must not meet a half-torn repository. What the
    // checkouts then reported rides along with the edit — a failed repository is the caller's
    // to show, never a silent "Done".
    return yield* withCheckoutLock(
      ChangeId.make(change.id),
      Effect.gen(function* () {
        // The record first: a write that loses to a phase change is a conflict before anything is
        // torn down, so a snapshot read before a PATCH cannot revert the phase or drop
        // `startedAt`. Tearing down first would leave the worktrees gone and the record untouched;
        // this way the cost of a failing teardown is an orphan checkout to remove by hand.
        const updated = yield* writeChangeAt({ ...change, checkouts: wanted }, change.revision ?? 0);
        // The old record decides how each departing checkout is removed (in place, and whether
        // its branch is Corvi's to delete); the new one is what the checkout run provisions. A
        // removal that fails is reported with the record's new state rather than thrown: the
        // write already won, so failing the request would show a list the page does not have and
        // skip the other removals and every setup. The page names what was left behind, and
        // nothing will retry the removal by itself.
        const leftBehind: ProvisionResult[] = [];
        const notes: string[] = [];
        for (const spec of teardown) {
          const removal = yield* removeWorktree(change, spec.path).pipe(Effect.result);
          if (removal._tag === "Success") notes.push(...removal.success);
          else {
            if (removal.failure._tag === "CheckoutRemovalFailed") notes.push(...removal.failure.notes);
            leftBehind.push({
              integration: "git",
              ok: false,
              error:
                `${basename(spec.path)} was left behind: ${removal.failure.message} — remove the ` +
                `checkout yourself, or add the repository back and remove it again`,
            });
          }
        }
        const run = yield* runCheckouts(
          updated,
          setup.map((spec) => spec.path),
        ).pipe(Effect.provide(changeWorkLayer(changePairs())));
        return {
          _tag: "Done",
          change: updated,
          provision: [...leftBehind, ...run.provision],
          refresh: run.refresh,
          notes,
          checkedOut: run.checkedOut,
        } satisfies SetReposResult;
      }),
    );
  });

/** The card's Fast-forward action: one repository's freshness move, under this change's checkout
 * lock and through the same policy provisioning runs. Every outcome that is not an advance is the
 * caller's refusal, named — a row the page no longer offers cannot claim success. */
const fastForward = (change: Change, repo: string): Effect.Effect<void, BadRequestError | CheckoutRunError> =>
  Effect.gen(function* () {
    const spec = specFor(change, repo);
    if (spec === undefined)
      return yield* new BadRequestError({
        message: `${basename(repo)} is not one of this change's repositories`,
      });
    const link = repositoryFromSpec(ChangeId.make(change.id), spec);
    const report = yield* withCheckoutLock(
      ChangeId.make(change.id),
      Effect.gen(function* () {
        const work = yield* ChangeWork;
        return yield* work.refreshRepository(link.changeId, link.repositoryId);
      }).pipe(Effect.provide(changeWorkLayer(changePairs()))),
    );
    // Nothing to move is the wanted end state: a stale click on a current branch is idempotent.
    if (report._tag === "Advanced" || report._tag === "Current") return;
    const reason = report._tag === "FetchFailed" ? `fetch failed: ${report.reason}` : report.reason;
    return yield* new BadRequestError({
      message: `could not fast-forward ${basename(repo)}: ${reason}`,
    });
  });

/** The `git` integration's action runner, in Effect. */
export const gitRun = (
  change: Change,
  action: string,
  repo?: string,
): Effect.Effect<void, CliError | BadRequestError | CheckoutRunError> =>
  Effect.gen(function* () {
    if (!repo) {
      return yield* new BadRequestError({ message: "repo required" });
    }
    if (action === "add") {
      const run = yield* provisionRepositories(change, [repo]);
      // A click deserves an answer: a checkout that failed is the action's failure, as it was
      // before the consolidation — the row stays and its action is the retry.
      const failed = run.provision.filter((result) => !result.ok);
      if (failed.length > 0)
        return yield* new BadRequestError({
          message: failed.map((result) => result.error ?? "checkout failed").join("; "),
        });
      return;
    }

    // Fast-forward: the refresh half of the one checkout policy, on demand and on the checkout
    // that is there. Fetching first means the click advances to the latest remote ref, and the
    // policy never rewrites a branch — behind and nothing of its own, or nothing happens and the
    // row says why. It provisions nothing, so a stale click on a checkout that is gone fails
    // instead of quietly creating one.
    if (action === FAST_FORWARD) return yield* fastForward(change, repo);

    // Opening: the worktree when there is one, the repository itself when it is used in place.
    const opener = openers.find((o) => o.id === action);
    if (opener) {
      const path = (yield* checkoutFor(change, repo)) ?? repo;
      yield* shOrThrow(opener.command(path));
      return;
    }

    return yield* new BadRequestError({ message: `unknown git action: ${action}` });
  });
