/**
 * Auto-update: the app updating itself from the checkout it runs from.
 *
 * The feature is for the installed app alone (its window spawns the server with `CORVI_APP_KIND`),
 * on the remote's default branch: a dev server, the browser fallback and a feature branch have no
 * business pulling under a running process or reinstalling an app some other checkout owns. What
 * is new is checked on its own cadence — at startup and every two hours — and read from the last
 * check; the update itself runs the plan below, journaled step by step on the shared
 * operation-progress shape (apps/server/src/app-update/journal.ts) so a run that stops half way
 * says where it stopped and picks up from there on "Try again".
 *
 * The mutating steps run as themselves — `git pull --ff-only` through the repositories
 * capability (a fast-forward exactly, never a merge), and the two Bun commands through the app's
 * shell, which is also the seam a test scripts them at.
 */
import { realpath } from "node:fs/promises";
import { resolve } from "node:path";
import { errorDetail } from "../capabilities/effect/support.ts";
import { Effect, Exit, Schedule, Schema, Semaphore } from "effect";

import { AbsolutePath } from "@corvi/contracts/paths";
import type { CliError } from "@corvi/contracts/errors";
import {
  Repositories,
  type CheckoutError,
  type IncomingCommit,
  type NotARepository,
} from "@corvi/repositories";
import type {
  AppUpdateStatusDto,
  AppWorktreeDto,
  IncomingCommitDto,
  InstallWorktreeRequestDto,
  OperationProgressDto,
  OperationStepDto,
} from "@corvi/contracts/api";
import { shOrThrow } from "../capabilities/shell.ts";
import { commandAvailable } from "../capabilities/os.ts";
import { announce } from "../capabilities/bus.ts";
import { layer as repositoriesLayer } from "@corvi/repositories/node";
import {
  detectInstalledExtensions,
  installExtensionCommand,
  type ExtensionDirs,
  type GlobalExtensionName,
} from "./extensions.ts";
import { readJournal, writeJournal, type UpdateJournalError, type UpdateJournalRecord } from "./journal.ts";

/** Where the running app's checkout is, whether this run is the installed app's own, and — where
 * the platform installs the app as one bundle — which bundle that is. Read once at the
 * composition root (apps/server/src/server.ts), never from inside an operation. */
export type AppUpdateOptions = {
  readonly root: string;
  readonly app: boolean;
  /** The installed bundle this run is the app of, when its window named one
   * (`CORVI_APP_BUNDLE`, macOS). Its presence is what makes the reinstall replace that bundle
   * in place instead of quitting the app it runs in. */
  readonly bundle?: string;
  /** Global agent extension directories, captured once at the composition root so operations
   * never read `process.env` directly. */
  readonly extensionDirs?: ExtensionDirs;
};

/** The update is refused right now; `reason` is what the dialog shows in place of the button. */
export class UpdateRefused extends Schema.TaggedError<UpdateRefused>()("UpdateRefused", {
  reason: Schema.String,
}) {}

/** Another update is already running; a second one would race it for the tree and the journal. */
export class UpdateBusy extends Schema.TaggedError<UpdateBusy>()("UpdateBusy", {
  reason: Schema.String,
}) {}

/** When this process started: an update that finished before it cannot be one whose restart is
 * still pending — the journal keeps its record across restarts on purpose. */
const SERVER_STARTED_AT = Date.now();

/** The check's cadence, per the product decision: two hours. */
const CHECK_INTERVAL_MS = 2 * 60 * 60 * 1000;

// The checker's dedup state: which tip was announced last, and when a check last ran. Owned by
// this module because there is one checker per server; a fresh server announces what it finds.
let announcedTip: string | undefined;
let lastChecked: string | undefined;
/** One run at a time, across requests: taken before anything reads or writes, and held until
 * the background run ends. The holder is a token, so a late release from a run that already let
 * go can never free the next run's guard. The lock makes a run's last journal write and its
 * release one step, so no start is refused for a run whose journal already reads finished. */
let running: symbol | undefined;
const guardLock = Semaphore.makeUnsafe(1);

type RunToken = symbol;

/** The guard for a new run, or undefined while another run holds it. */
const takeGuard = (): Effect.Effect<RunToken | undefined> =>
  guardLock.withPermit(
    Effect.sync(() => {
      if (running !== undefined) return undefined;
      const token = Symbol("app-update run");
      running = token;
      return token;
    }),
  );

/** Let go of the guard, if this token still holds it. */
const releaseGuard = (token: RunToken): Effect.Effect<void> =>
  Effect.sync(() => {
    if (running === token) running = undefined;
  });

/** A run's last journal write — finished, or failed — and the release of its guard, together. */
const closeRun = (token: RunToken, record: UpdateJournalRecord): Effect.Effect<void, UpdateJournalError> =>
  guardLock.withPermit(writeJournal(record).pipe(Effect.ensuring(releaseGuard(token))));

/** The forge's web home for a remote URL — `github.com/owner/repo` in any spelling git accepts.
 * Undefined for anything else: the app links to commits and compares where it can prove the page
 * exists, and shows plain text rows elsewhere. */
// Pure and synchronous: nothing for an Effect to wrap.
export const webBase = (remoteUrl: string): string | undefined => {
  const cleaned = remoteUrl
    .trim()
    .replace(/\.git\/?$/, "")
    .replace(/\/$/, "");
  const match = /^(?:https?:\/\/|ssh:\/\/git@|git@)github\.com[:/](.+)$/.exec(cleaned);
  return match?.[1] ? `https://github.com/${match[1]}` : undefined;
};

/** The forge's page for one commit, when the remote lives at one that can be linked to. */
// Pure and synchronous: nothing for an Effect to wrap.
export const commitUrl = (remoteUrl: string | undefined, sha: string): string | undefined => {
  const base = remoteUrl === undefined ? undefined : webBase(remoteUrl);
  return base === undefined ? undefined : `${base}/commit/${sha}`;
};

/** The forge's compare page for a range, when the remote lives at one that can be linked to. */
// Pure and synchronous: nothing for an Effect to wrap.
export const comparePage = (remoteUrl: string | undefined, from: string, to: string): string | undefined => {
  const base = remoteUrl === undefined ? undefined : webBase(remoteUrl);
  return base === undefined ? undefined : `${base}/compare/${from}...${to}`;
};

type StepDef = { readonly id: string; readonly label: string };

const EXTENSIONS_STEP: StepDef = { id: "extensions", label: "update agent extensions" };

/** The update plan, in the order it runs, as the journal shows it. Every global agent extension
 * Corvi linked — working or dangling — is repointed at the updated checkout last: a link left in
 * a removed worktree is repaired, and every extension runs the code the app now runs. */
const updateStepPlan = (includeExtensions: boolean): readonly StepDef[] => [
  { id: "pull", label: "pull the latest code" },
  { id: "install", label: "install dependencies" },
  { id: "reinstall", label: "rebuild and reinstall the app" },
  ...(includeExtensions ? [EXTENSIONS_STEP] : []),
];

/** The worktree-install plan: install dependencies, rebuild/reinstall the app, and optionally
 * repoint already-installed global agent extensions. Never runs `git pull`. */
const worktreeStepPlan = (includeExtensions: boolean): readonly StepDef[] =>
  includeExtensions
    ? [
        { id: "install", label: "install dependencies" },
        { id: "reinstall", label: "rebuild and reinstall the app" },
        EXTENSIONS_STEP,
      ]
    : [
        { id: "install", label: "install dependencies" },
        { id: "reinstall", label: "rebuild and reinstall the app" },
      ];

/** Canonical filesystem path for comparing worktree entries against the running root (resolves
 * symlinks like `/var` -> `/private/var` on macOS, falling back to `path.resolve`). */
const canonical = (path: string): Effect.Effect<string> =>
  Effect.promise(() => realpath(path).catch(() => resolve(path)));

/** How long the two Bun steps may take. The shared CLI bound is for a `git status`; a rebuild
 * downloads Electron after an upgrade and packs a 200 MB bundle, so it names its own. Ten
 * minutes rather than none, so a packager that hangs still ends the run with a message. */
const STEP_LIMITS = { timeoutSeconds: 10 * 60 } as const;

/** The reinstall's command. When the window said which bundle the app is (macOS), the installer
 * replaces that bundle in place and leaves this server — and the window it serves — running:
 * quitting the app here would signal the process group this step runs in, killing the step and
 * the journal write that follows it. Its own **Restart now** relaunches into the new bundle. A
 * run without a bundle (Linux, a dev checkout) has nothing to quit either way and keeps
 * `app:install`. */
// Pure and synchronous: nothing for an Effect to wrap.
const reinstallCommand = (bundle: string | undefined): readonly string[] =>
  bundle === undefined
    ? ["bun", "run", "app:install"]
    : ["bun", "apps/desktop/src/install.ts", "install", "--in-place", bundle];

/** One step's work: the fast-forward through the repositories capability, and the two Bun
 * commands through the app's shell. The installer internally re-runs the install and the page
 * build — accepted duplication, for three honest visible steps. */
const runStep = (
  options: AppUpdateOptions,
  root: AbsolutePath,
  id: string,
  extensions: readonly GlobalExtensionName[] = [],
): Effect.Effect<unknown, CliError | CheckoutError | NotARepository, Repositories> => {
  if (id === "pull")
    return Effect.flatMap(Repositories, (repositories) => repositories.pullFastForward(root));
  if (id === "install") return shOrThrow(["bun", "install"], root, STEP_LIMITS);
  if (id === "extensions") {
    const dirs = options.extensionDirs;
    return dirs === undefined
      ? Effect.void
      : Effect.forEach(extensions, (name) =>
          shOrThrow(installExtensionCommand(name, dirs), root, STEP_LIMITS),
        );
  }
  return shOrThrow(reinstallCommand(options.bundle), root, STEP_LIMITS);
};

/** The journal with one step's state; the plan is written whole before anything runs, so a step
 * is always an update in place. */
// Pure and synchronous: nothing for an Effect to wrap.
const withStep = (progress: UpdateJournalRecord, step: OperationStepDto): UpdateJournalRecord => ({
  ...progress,
  steps: progress.steps.map((existing) => (existing.id === step.id ? step : existing)),
});

/** What an update decides on: eligibility and what is new. The upstream tip rides along
 * internally — it is the identity one "new version" notice is announced once per. */
type Snapshot = {
  readonly eligible: boolean;
  readonly reason?: string;
  readonly behind: number;
  readonly commits: IncomingCommitDto[];
  readonly compareUrl?: string;
  readonly refusal?: string;
  readonly tip?: string;
  readonly worktrees?: AppWorktreeDto[];
  readonly installedExtensions?: string[];
};

// Pure and synchronous: nothing for an Effect to wrap.
const ineligible = (
  reason: string,
  extra?: { readonly worktrees?: AppWorktreeDto[]; readonly installedExtensions?: string[] },
): Snapshot => ({
  eligible: false,
  reason,
  behind: 0,
  commits: [],
  ...(extra?.worktrees !== undefined ? { worktrees: extra.worktrees } : {}),
  ...(extra?.installedExtensions !== undefined ? { installedExtensions: extra.installedExtensions } : {}),
});

/** List usable (non-bare, non-prunable) worktrees of the repository at `root`, marking which one
 * is currently running. */
const listAppWorktrees = (root: AbsolutePath): Effect.Effect<AppWorktreeDto[], never, Repositories> =>
  Effect.gen(function* () {
    const repositories = yield* Repositories;
    const raw = yield* repositories.listWorktrees(root).pipe(Effect.catch(() => Effect.succeed([])));
    const currentRoot = yield* canonical(root);
    const usable = raw.filter((wt) => !wt.bare && !wt.prunable);
    return yield* Effect.forEach(usable, (wt) =>
      Effect.map(canonical(wt.path), (resolved): AppWorktreeDto => ({
        path: wt.path,
        ...(wt.branch !== undefined ? { branch: wt.branch } : {}),
        ...(wt.head !== undefined ? { head: wt.head } : {}),
        main: wt.main,
        current: resolved === currentRoot,
      })),
    );
  });

/** The facts, gathered live: every read failure becomes a reason, never a defect — a status the
 * page can show is the point, and "could not read the checkout" is one. With `fresh`, the remote
 * is fetched first and a fetch that cannot reach it refuses the update; without it, everything
 * comes from local state and costs no network call. */
const assess = (options: AppUpdateOptions, fresh: boolean): Effect.Effect<Snapshot, never, Repositories> =>
  Effect.gen(function* () {
    // The gate first, before anything touches git: a dev server or a browser-fallback run has no
    // business fetching, and its checkout is not this feature's subject.
    if (!options.app) return yield* Effect.succeed(ineligible("not running as the installed app"));
    const tooling = yield* Effect.sync(() => commandAvailable("git") && commandAvailable("bun"));
    if (!tooling) return yield* Effect.succeed(ineligible("git and bun must be on PATH"));
    const repositories = yield* Repositories;
    const root = AbsolutePath.make(options.root);
    // Worktrees and installed extensions are independent of upstream/branch health: gather them
    // outside the upstream check so a broken remote or upstream read never hides the switcher.
    const worktrees = yield* listAppWorktrees(root);
    const installedExtensions =
      worktrees.length > 0 ? [...(yield* detectInstalledExtensions(options.extensionDirs))] : undefined;
    const shared =
      worktrees.length > 0
        ? { worktrees, ...(installedExtensions !== undefined ? { installedExtensions } : {}) }
        : undefined;
    const facts = yield* Effect.result(
      Effect.gen(function* () {
        const checkout = yield* repositories.inspectCheckout(root);
        if (checkout._tag === "Missing") return ineligible("the app is not running from a git repository");
        if (checkout.branch === undefined) return ineligible("the checkout is on a detached HEAD", shared);
        const defaultBranch = yield* repositories.defaultRemoteBranch(root);
        if (defaultBranch === undefined)
          return ineligible("the checkout has no remote default branch to update from", shared);
        if (checkout.branch !== defaultBranch)
          return ineligible(`not on the ${defaultBranch} branch`, shared);

        // A fetch that fails is not a dead check: the remote-tracking refs still say what was
        // new last time, and the update itself refuses with the reason below.
        const fetched = fresh
          ? yield* Effect.result(repositories.fetchRemote(root))
          : ({ _tag: "Success" } as const);
        const upstream = yield* repositories.inspectUpstream(root);
        const dirty = yield* repositories.workingTreeDirty(root);
        const incoming: readonly IncomingCommit[] =
          upstream.behind > 0 ? yield* repositories.incomingCommits(root) : [];
        const commits = incoming.map((commit) => ({
          sha: commit.sha,
          subject: commit.subject,
          ...(commitUrl(upstream.remoteUrl, commit.sha)
            ? { url: commitUrl(upstream.remoteUrl, commit.sha) }
            : {}),
        }));
        // The refusal matters only beside a new version: without one there is nothing to refuse,
        // and a check that could not reach the remote says nothing at all (silently, logged).
        const refusal =
          upstream.behind === 0
            ? undefined
            : fetched._tag === "Failure"
              ? "could not reach the remote"
              : dirty
                ? "uncommitted changes in the checkout"
                : upstream.ahead > 0
                  ? `${upstream.ahead} unpushed commit(s) in the checkout`
                  : undefined;
        return {
          eligible: true,
          behind: upstream.behind,
          commits,
          ...(comparePage(upstream.remoteUrl, checkout.head ?? "", upstream.tip ?? "")
            ? { compareUrl: comparePage(upstream.remoteUrl, checkout.head ?? "", upstream.tip ?? "") }
            : {}),
          ...(refusal !== undefined ? { refusal } : {}),
          ...(upstream.tip !== undefined ? { tip: upstream.tip } : {}),
          ...(shared ?? {}),
        } satisfies Snapshot;
      }),
    );
    return facts._tag === "Failure"
      ? ineligible(`could not read the checkout: ${errorDetail(facts.failure, "the update failed")}`, shared)
      : facts.success;
  });

/** Strip journal-only metadata so `progress` on the wire stays a clean `OperationProgressDto`. */
const toProgress = (journal: UpdateJournalRecord | null): OperationProgressDto | null =>
  journal === null
    ? null
    : {
        startedAt: journal.startedAt,
        ...(journal.finishedAt !== undefined ? { finishedAt: journal.finishedAt } : {}),
        steps: journal.steps,
        ...(journal.error !== undefined ? { error: journal.error } : {}),
      };

/** Whether an update finished in this running app: the journal keeps its record across restarts,
 * but the restart it asks for is only pending until the app has done it. */
// Pure and synchronous: nothing for an Effect to wrap.
const restartPending = (progress: OperationProgressDto | null): boolean =>
  progress !== null &&
  progress.finishedAt !== undefined &&
  progress.error === undefined &&
  Date.parse(progress.finishedAt) >= SERVER_STARTED_AT;

// Pure and synchronous: nothing for an Effect to wrap.
const statusFrom = (
  snapshot: Snapshot,
  journal: UpdateJournalRecord | null,
  checkedAt: string | undefined,
): AppUpdateStatusDto => {
  const progress = toProgress(journal);
  return {
    eligible: snapshot.eligible,
    ...(snapshot.reason !== undefined ? { reason: snapshot.reason } : {}),
    ...(checkedAt !== undefined ? { checkedAt } : {}),
    behind: snapshot.behind,
    commits: snapshot.commits,
    ...(snapshot.compareUrl !== undefined ? { compareUrl: snapshot.compareUrl } : {}),
    ...(snapshot.refusal !== undefined ? { refusal: snapshot.refusal } : {}),
    progress,
    restartPending: restartPending(progress),
    ...(snapshot.worktrees !== undefined ? { worktrees: snapshot.worktrees } : {}),
    ...(snapshot.installedExtensions !== undefined
      ? { installedExtensions: snapshot.installedExtensions }
      : {}),
    ...(journal?.worktree !== undefined ? { installingWorktree: journal.worktree } : {}),
    ...(journal?.extensions !== undefined ? { installingExtensions: journal.extensions } : {}),
  };
};

/** What the app knows about updating itself, from the last check and the journal: local reads
 * only, so a page may ask as often as it likes. */
export const updateStatus = (
  options: AppUpdateOptions,
): Effect.Effect<AppUpdateStatusDto, UpdateJournalError, Repositories> =>
  Effect.gen(function* () {
    const snapshot = yield* assess(options, false);
    return statusFrom(snapshot, yield* readJournal(), lastChecked);
  });

/** One check now: fetch, read the facts, and say "update" once per new tip. A tip is announced
 * exactly once — the schedule rediscovers the same version every two hours, and a page that
 * heard it twice would toast it twice. */
export const checkUpdate = (
  options: AppUpdateOptions,
): Effect.Effect<AppUpdateStatusDto, UpdateJournalError, Repositories> =>
  Effect.gen(function* () {
    const snapshot = yield* assess(options, true);
    lastChecked = new Date().toISOString();
    if (snapshot.tip !== undefined && snapshot.behind > 0) {
      if (announcedTip !== snapshot.tip) {
        announcedTip = snapshot.tip;
        announce("update");
      }
    } else {
      announcedTip = undefined;
    }
    return statusFrom(snapshot, yield* readJournal(), lastChecked);
  });

/** The checks: once at startup, then every two hours for as long as the fiber that runs them
 * lives (the server forks this into its application scope, so it never blocks the listen). A
 * check that cannot run is logged rather than fatal. Only the installed app checks at all. */
export const updateChecksLoop = (options: AppUpdateOptions): Effect.Effect<void> =>
  options.app
    ? checkUpdate(options).pipe(
        Effect.provide(repositoriesLayer),
        Effect.catch((error) => Effect.sync(() => console.error("could not check for updates:", error))),
        Effect.catchDefect((defect) =>
          Effect.sync(() => console.error("could not check for updates:", defect)),
        ),
        Effect.repeat(Schedule.spaced(CHECK_INTERVAL_MS)),
        Effect.asVoid,
      )
    : Effect.void;

/** An update that was running when the server stopped is not running now: its journal is closed
 * here at startup, so the dialog reads "stopped" and offers "Try again" instead of waiting for a
 * run that is gone. */
export const closeInterruptedUpdate = (): Effect.Effect<void, UpdateJournalError> =>
  Effect.gen(function* () {
    const journal = yield* readJournal();
    if (journal === null || journal.finishedAt !== undefined) return;
    const message = "the update was interrupted";
    yield* writeJournal({
      ...journal,
      steps: journal.steps.map((step) =>
        step.state === "running" ? { ...step, state: "failed" as const, detail: message } : step,
      ),
      finishedAt: new Date().toISOString(),
      error: message,
    });
  });

/**
 * Start the update and answer at once with the opening status.
 *
 * The opening reads the facts fresh and decides: "already up to date" answers without a journal
 * when the version moved on by itself, a refusal (uncommitted work, commits that were never
 * pushed, a remote that cannot be reached) names why in place of the button, and otherwise the
 * plan is journaled and the steps run in the background — a minute of Bun is no request's to
 * hold open. The journal is where a page watches the run, so closing the dialog or reloading
 * costs nothing. A second start while one runs is refused, never raced; a run that the journal
 * says has finished no longer holds the guard.
 */
export type UpdateStart =
  | { readonly _tag: "Started"; readonly status: AppUpdateStatusDto }
  | { readonly _tag: "AlreadyUpToDate"; readonly status: AppUpdateStatusDto };

export const startUpdate = (
  options: AppUpdateOptions,
): Effect.Effect<UpdateStart, UpdateRefused | UpdateBusy | UpdateJournalError, Repositories> =>
  Effect.gen(function* () {
    const token = yield* takeGuard();
    if (token === undefined) return yield* new UpdateBusy({ reason: "an update is already running" });
    // An opening that fails has taken its last step: release at once, so a refusal costs the
    // next start nothing.
    const opened = yield* openUpdate(options).pipe(
      Effect.onExit((exit) => (Exit.isSuccess(exit) ? Effect.void : releaseGuard(token))),
    );
    const { opening } = opened;
    if (opening._tag === "AlreadyUpToDate") {
      yield* releaseGuard(token);
      return opening;
    }
    // The run owns the guard from here to its own end, and lets go of it with its last journal
    // write; the `ensuring` covers a run that ends without one (interrupted, or a defect).
    yield* Effect.forkDetach(
      runSteps(options, token, AbsolutePath.make(options.root), opened.plan, opened.extensions).pipe(
        Effect.catch((error) =>
          Effect.sync(() => console.error("the update stopped:", errorDetail(error, "the update failed"))),
        ),
        Effect.ensuring(releaseGuard(token)),
      ),
    );
    return opening;
  });

/**
 * Build and install the app from a chosen worktree of this repository (including the main
 * checkout or the currently running checkout), optionally repointing already-installed global
 * agent extensions to that worktree. Never runs `git pull`, and refuses any path that is not
 * listed as a usable worktree of the running checkout's repository.
 */
export const startWorktreeInstall = (
  options: AppUpdateOptions,
  request: InstallWorktreeRequestDto,
): Effect.Effect<AppUpdateStatusDto, UpdateRefused | UpdateBusy | UpdateJournalError, Repositories> =>
  Effect.gen(function* () {
    const token = yield* takeGuard();
    if (token === undefined) return yield* new UpdateBusy({ reason: "an update is already running" });
    const opened = yield* openWorktreeInstall(options, request).pipe(
      Effect.onExit((exit) => (Exit.isSuccess(exit) ? Effect.void : releaseGuard(token))),
    );
    yield* Effect.forkDetach(
      runSteps(options, token, opened.targetRoot, opened.plan, opened.extensions).pipe(
        Effect.catch((error) =>
          Effect.sync(() => console.error("the install stopped:", errorDetail(error, "the install failed"))),
        ),
        Effect.ensuring(releaseGuard(token)),
      ),
    );
    return opened.status;
  });

const openWorktreeInstall = (
  options: AppUpdateOptions,
  request: InstallWorktreeRequestDto,
): Effect.Effect<
  {
    readonly targetRoot: AbsolutePath;
    readonly plan: readonly StepDef[];
    readonly extensions: readonly GlobalExtensionName[];
    readonly status: AppUpdateStatusDto;
  },
  UpdateRefused | UpdateJournalError,
  Repositories
> =>
  Effect.gen(function* () {
    if (!options.app) return yield* new UpdateRefused({ reason: "not running as the installed app" });
    const tooling = yield* Effect.sync(() => commandAvailable("git") && commandAvailable("bun"));
    if (!tooling) return yield* new UpdateRefused({ reason: "git and bun must be on PATH" });
    const root = AbsolutePath.make(options.root);
    const worktrees = yield* listAppWorktrees(root);
    if (worktrees.length === 0)
      return yield* new UpdateRefused({
        reason: "the app is not running from a git repository",
      });
    const wanted = yield* canonical(request.path);
    const worktreeCanonicals = yield* Effect.forEach(worktrees, (wt) =>
      Effect.map(canonical(wt.path), (resolved) => ({ wt, resolved })),
    );
    const target = worktreeCanonicals.find((entry) => entry.resolved === wanted)?.wt;
    if (target === undefined)
      return yield* new UpdateRefused({
        reason: "the selected path is not a worktree of this repository",
      });

    const installed = yield* detectInstalledExtensions(options.extensionDirs);
    const includeExtensions = request.extensions === true && installed.length > 0;
    const plan = worktreeStepPlan(includeExtensions);
    const previous = yield* readJournal();
    const prevWorktreeCanonical =
      previous?.worktree !== undefined ? yield* canonical(previous.worktree) : undefined;
    const continuing =
      previous !== null &&
      (previous.finishedAt === undefined || previous.error !== undefined) &&
      prevWorktreeCanonical === wanted &&
      Boolean(previous.extensions) === includeExtensions;
    const kept = new Set(
      continuing && previous !== null
        ? previous.steps.filter((step) => step.state === "done").map((step) => step.id)
        : [],
    );
    const progress: UpdateJournalRecord = {
      startedAt: new Date().toISOString(),
      steps: plan.map((step) =>
        kept.has(step.id) ? { ...step, state: "done" as const } : { ...step, state: "waiting" as const },
      ),
      worktree: target.path,
      extensions: includeExtensions,
    };
    yield* writeJournal(progress);
    const snapshot = yield* assess(options, false);
    return {
      targetRoot: AbsolutePath.make(target.path),
      plan,
      extensions: includeExtensions ? installed : [],
      status: statusFrom(snapshot, progress, lastChecked),
    };
  });

/** The opening: read the facts fresh, decide, and journal the plan the run starts from. A
 * stopped or failed run is *continued* — the steps its journal records as done are kept, and
 * the first one that is not runs — while a finished run is history and a new update starts
 * from the top. */
const openUpdate = (
  options: AppUpdateOptions,
): Effect.Effect<
  {
    readonly opening: UpdateStart;
    readonly plan: readonly StepDef[];
    readonly extensions: readonly GlobalExtensionName[];
  },
  UpdateRefused | UpdateJournalError,
  Repositories
> =>
  Effect.gen(function* () {
    const snapshot = yield* assess(options, true);
    const extensions = yield* detectInstalledExtensions(options.extensionDirs);
    const plan = updateStepPlan(extensions.length > 0);
    lastChecked = new Date().toISOString();
    const previous = yield* readJournal();
    const continuing =
      previous !== null &&
      previous.worktree === undefined &&
      (previous.finishedAt === undefined || previous.error !== undefined);
    if (!snapshot.eligible)
      return yield* new UpdateRefused({ reason: snapshot.reason ?? "the app cannot update itself" });
    if (!continuing) {
      if (snapshot.behind === 0)
        return {
          opening: {
            _tag: "AlreadyUpToDate" as const,
            status: statusFrom(snapshot, previous, lastChecked),
          },
          plan,
          extensions,
        };
      if (snapshot.refusal !== undefined) return yield* new UpdateRefused({ reason: snapshot.refusal });
    }
    const kept = new Set(
      continuing && previous !== null
        ? previous.steps.filter((step) => step.state === "done").map((step) => step.id)
        : [],
    );
    const progress: UpdateJournalRecord = {
      startedAt: new Date().toISOString(),
      steps: plan.map((step) =>
        kept.has(step.id) ? { ...step, state: "done" as const } : { ...step, state: "waiting" as const },
      ),
    };
    yield* writeJournal(progress);
    return {
      opening: { _tag: "Started" as const, status: statusFrom(snapshot, progress, lastChecked) },
      plan,
      extensions,
    };
  });

/** The run itself: every step the opening plan has not recorded as done, in order, journaled as
 * it goes. A failed step is recorded before the run stops, so a reload reads what happened
 * rather than a plan that is still "running" for ever. The record that ends the run, finished or
 * failed, is written together with the guard's release (`closeRun`). */
const runSteps = (
  options: AppUpdateOptions,
  token: RunToken,
  root: AbsolutePath,
  plan: readonly StepDef[],
  extensions: readonly GlobalExtensionName[],
): Effect.Effect<void, UpdateJournalError | CliError | CheckoutError | NotARepository, Repositories> =>
  Effect.gen(function* () {
    const opened = yield* readJournal();
    if (opened === null) return;
    let progress = opened;
    for (const step of plan) {
      if (progress.steps.find((existing) => existing.id === step.id)?.state === "done") continue;
      progress = withStep(progress, { ...step, state: "running" });
      yield* writeJournal(progress);
      const outcome = yield* Effect.result(runStep(options, root, step.id, extensions));
      if (outcome._tag === "Failure") {
        const message = errorDetail(outcome.failure, "the update failed");
        progress = {
          ...withStep(progress, { ...step, state: "failed", detail: message }),
          finishedAt: new Date().toISOString(),
          error: message,
        };
        yield* closeRun(token, progress);
        return yield* outcome.failure;
      }
      progress = withStep(progress, { ...step, state: "done" });
      yield* writeJournal(progress);
    }
    yield* closeRun(token, { ...progress, finishedAt: new Date().toISOString() });
  });
