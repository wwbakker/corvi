import { afterAll, expect, test } from "bun:test";
import { mkdir, readdir, rm, symlink } from "node:fs/promises";
import { join } from "node:path";
import { Effect } from "effect";

import { ANDROID_OFFER_FILE } from "@corvi/contracts/android-app";
import { stateDir } from "@corvi/configuration/node";
import { layer as repositoriesLayer } from "@corvi/repositories/node";
import type { Repositories } from "@corvi/repositories";
import { installOnPhone } from "../src/app-update/android.ts";
import { UpdateBusy, releaseGuard, takeGuard } from "../src/app-update/run-guard.ts";
import {
  checkUpdate,
  closeInterruptedUpdate,
  commitUrl,
  comparePage,
  startUpdate,
  startWorktreeInstall,
  updateStatus,
  webBase,
  type AppUpdateOptions,
} from "../src/app-update/update.ts";
import {
  budget,
  captureErrors,
  fakeShell,
  poll,
  runSh,
  runWithShell,
  testTempDir,
  waitFor,
  withRuntimeConfig,
  type FakeShell,
} from "./helpers.ts";

/**
 * The app updating itself: what makes it eligible, what a check finds, and the update's three
 * steps over real git in fixture repositories and a scripted shell for the two Bun commands —
 * never `bun install`, `bun run app:install`, or the installed app itself
 * (docs/guides/testing.md).
 */

type Fixture = { tmp: string; remote: string; seed: string; app: string };

const cleanups: string[] = [];

const git = async (args: readonly string[], cwd?: string): Promise<void> => {
  await runSh(["git", ...args], cwd);
};

/** A bare remote and the app's own checkout cloned from it — the smallest world the feature
 * believes in. The remote is a local path, so a check is a fetch that needs no network. */
const fixture = async (label: string): Promise<Fixture> => {
  const tmp = await testTempDir(`update-${label}`);
  cleanups.push(tmp);
  const remote = join(tmp, "remote.git");
  const seed = join(tmp, "seed");
  const app = join(tmp, "app");
  await git(["init", "-q", "--bare", "-b", "main", remote]);
  await git(["init", "-q", "-b", "main", seed]);
  await git(["-c", "user.email=t@t", "-c", "user.name=t", "commit", "--allow-empty", "-m", "one"], seed);
  await git(["remote", "add", "origin", remote], seed);
  await git(["push", "-q", "-u", "origin", "main"], seed);
  await git(["clone", "-q", remote, app]);
  return { tmp, remote, seed, app };
};

/** The remote moves on: a commit the app's checkout does not have yet, and its sha. */
const advance = async (f: Fixture, subject: string): Promise<string> => {
  await git(["-c", "user.email=t@t", "-c", "user.name=t", "commit", "--allow-empty", "-m", subject], f.seed);
  await git(["push", "-q", "origin", "main"], f.seed);
  const head = await runSh(["git", "rev-parse", "HEAD"], f.seed);
  return head.stdout.trim();
};

const headOf = async (dir: string): Promise<string> =>
  (await runSh(["git", "rev-parse", "HEAD"], dir)).stdout.trim();

const options = (f: Fixture): AppUpdateOptions => ({ root: f.app, app: true });

const run = <A, E>(shell: FakeShell, effect: Effect.Effect<A, E, Repositories>): Promise<A> =>
  runWithShell(shell, effect.pipe(Effect.provide(repositoriesLayer)));

const journalPath = (): string => join(stateDir(), "app-update.json");

type JournalRecord = {
  startedAt: string;
  finishedAt?: string;
  error?: string;
  steps: { id: string; label: string; state: string; detail?: string }[];
};

const journal = async (): Promise<JournalRecord | null> =>
  Bun.file(journalPath())
    .json()
    .catch(() => null);

const clearJournal = async (): Promise<void> => {
  await rm(journalPath(), { force: true });
};

/** The run is done when the journal says so — condition-driven, never a guessed sleep. The run
 * lets go of its guard together with that last write, so a next start may follow at once. */
const settled = async (): Promise<JournalRecord> => {
  const record = await poll(journal, (read) => read?.finishedAt !== undefined, budget(30_000), 50);
  if (record?.finishedAt === undefined) throw new Error("the update never settled");
  return record;
};

/** Read the journal back to back, with no pause, until it says the run finished: the earliest a
 * page could see it. */
const finishedTheMomentItIs = async (): Promise<JournalRecord> => {
  const deadline = Date.now() + 30_000;
  for (;;) {
    const record = await journal();
    if (record?.finishedAt !== undefined) return record;
    if (Date.now() > deadline) throw new Error("the update never settled");
  }
};

/** Start a run whose step fails, and wait for its end. The detached run reports the failure on
 * `console.error` just after its last journal write, so the capture lasts until that line is in:
 * the test asserts it, and the test run's output stays free of a failure that was expected. */
const settledFailing = async <A>(
  start: () => Promise<A>,
): Promise<{ started: A; record: JournalRecord; logged: readonly string[] }> => {
  using errors = captureErrors();
  const started = await start();
  const record = await settled();
  await waitFor("the run to report its failure", async () => errors.lines.length > 0);
  return { started, record, logged: errors.lines };
};

afterAll(async () => {
  for (const tmp of cleanups) await rm(tmp, { recursive: true, force: true });
});

test("link building: every spelling of a GitHub remote, and plain text elsewhere", () => {
  expect(webBase("git@github.com:wwbakker/corvi.git")).toBe("https://github.com/wwbakker/corvi");
  expect(webBase("https://github.com/wwbakker/corvi.git")).toBe("https://github.com/wwbakker/corvi");
  expect(webBase("https://github.com/wwbakker/corvi")).toBe("https://github.com/wwbakker/corvi");
  expect(webBase("ssh://git@github.com/wwbakker/corvi.git")).toBe("https://github.com/wwbakker/corvi");
  expect(webBase("/home/wessel/Repos/corvi")).toBeUndefined();
  expect(webBase("https://gitlab.com/acme/app.git")).toBeUndefined();
  expect(commitUrl("git@github.com:acme/app.git", "abc")).toBe("https://github.com/acme/app/commit/abc");
  expect(commitUrl("/tmp/remote.git", "abc")).toBeUndefined();
  expect(comparePage("https://github.com/acme/app.git", "a1", "b2")).toBe(
    "https://github.com/acme/app/compare/a1...b2",
  );
});

test("the feature is absent outside the installed app, without touching git", async () => {
  await clearJournal();
  // A path no repository could be read from: the answer's reason proves the gate fired before
  // any git ran.
  const status = await run(fakeShell(), updateStatus({ root: "/nonexistent-for-sure", app: false }));
  expect(status.eligible).toBe(false);
  expect(status.reason).toBe("not running as the installed app");
  expect(status.behind).toBe(0);
  expect(status.progress).toBeNull();
});

test("a checkout that is not a repository, and one off the default branch, say why", async () => {
  await clearJournal();
  const tmp = await testTempDir("update-nonrepo");
  cleanups.push(tmp);
  const bare = await run(fakeShell(), updateStatus({ root: tmp, app: true }));
  expect(bare.eligible).toBe(false);
  expect(bare.reason).toBe("the app is not running from a git repository");

  const f = await fixture("branch");
  await git(["switch", "-q", "-c", "feature"], f.app);
  const off = await run(fakeShell(), updateStatus(options(f)));
  expect(off.eligible).toBe(false);
  expect(off.reason).toBe("not on the main branch");
});

test("check now: fetches and counts what is new, newest first", async () => {
  await clearJournal();
  const f = await fixture("check");
  await advance(f, "second");
  await advance(f, "third");
  const status = await run(fakeShell(), checkUpdate(options(f)));
  expect(status.eligible).toBe(true);
  expect(status.behind).toBe(2);
  expect(status.commits.map((c) => c.subject)).toEqual(["third", "second"]);
  expect(status.checkedAt).toBeDefined();
  // A local path is not a forge: the rows are plain text.
  expect(status.commits.every((c) => c.url === undefined)).toBe(true);
  expect(status.compareUrl).toBeUndefined();
});

test("the dialog's rows link to GitHub when the remote lives there", async () => {
  await clearJournal();
  const f = await fixture("links");
  const sha = await advance(f, "second");
  // Fetch from the local path first, then say the remote is GitHub's: the status read after it
  // is local-only, which is exactly what the page polls.
  await git(["fetch", "-q", "origin"], f.app);
  await git(["remote", "set-url", "origin", "git@github.com:acme/app.git"], f.app);
  const status = await run(fakeShell(), updateStatus(options(f)));
  expect(status.behind).toBe(1);
  expect(status.commits[0]?.sha).toBe(sha);
  expect(status.commits[0]?.url).toBe(`https://github.com/acme/app/commit/${sha}`);
  expect(status.compareUrl).toBe(`https://github.com/acme/app/compare/${await headOf(f.app)}...${sha}`);
});

test("the update is refused — with the reason — for uncommitted and unpushed work", async () => {
  await clearJournal();
  const f = await fixture("refuse");
  await advance(f, "second");

  await Bun.write(join(f.app, "notes.txt"), "hello");
  const dirty = await run(fakeShell(), checkUpdate(options(f)));
  expect(dirty.behind).toBe(1);
  expect(dirty.refusal).toBe("uncommitted changes in the checkout");

  await rm(join(f.app, "notes.txt"));
  await git(["-c", "user.email=t@t", "-c", "user.name=t", "commit", "--allow-empty", "-m", "local"], f.app);
  const unpushed = await run(fakeShell(), checkUpdate(options(f)));
  expect(unpushed.refusal).toBe("1 unpushed commit(s) in the checkout");
});

test("a remote that cannot be reached refuses the update rather than guessing", async () => {
  await clearJournal();
  const f = await fixture("offline");
  await advance(f, "second");
  // The last successful check saw "second"; the remote then moved on and went away.
  await git(["fetch", "-q", "origin"], f.app);
  await advance(f, "third");
  await rm(f.remote, { recursive: true, force: true });
  const status = await run(fakeShell(), checkUpdate(options(f)));
  // The remote-tracking refs still know the version that is new; taking it is refused.
  expect(status.behind).toBe(1);
  expect(status.refusal).toBe("could not reach the remote");
});

test("update now: the three steps, in the journal and through the shell", async () => {
  await clearJournal();
  const f = await fixture("run");
  const sha = await advance(f, "second");
  const shell = fakeShell();
  const start = await run(shell, startUpdate(options(f)));
  // The request answers at once with the opening: a run accepted, and the plan journaled. What
  // happens next is the journal's to say.
  expect(start._tag).toBe("Started");
  expect(start.status.progress?.steps.map((s) => s.state)).toEqual(["waiting", "waiting", "waiting"]);
  const record = await settled();
  expect(record.steps.map((s) => [s.id, s.state])).toEqual([
    ["pull", "done"],
    ["install", "done"],
    ["reinstall", "done"],
  ]);
  expect(record.finishedAt).toBeDefined();
  expect(record.error).toBeUndefined();
  expect(shell.calls.map((c) => c.cmd)).toEqual([
    ["bun", "install"],
    ["bun", "run", "app:install"],
  ]);
  expect(await headOf(f.app)).toBe(sha);
  const status = await run(fakeShell(), updateStatus(options(f)));
  expect(status.behind).toBe(0);
  expect(status.restartPending).toBe(true);
});

test("an app that named its bundle reinstalls that bundle in place, and leaves itself running", async () => {
  await clearJournal();
  const f = await fixture("in-place");
  await advance(f, "second");
  const shell = fakeShell();
  const bundle = "/tmp/Corvi Sandbox.app";
  const start = await run(shell, startUpdate({ ...options(f), bundle }));
  expect(start._tag).toBe("Started");
  const record = await settled();
  expect(record.steps.map((s) => s.state)).toEqual(["done", "done", "done"]);
  // The installer is asked to replace the bundle that asked, rather than the installed app: it is
  // the app this step runs in, and quitting it would kill the step (apps/desktop/src/mac.ts).
  expect(shell.calls.map((c) => c.cmd)).toEqual([
    ["bun", "install"],
    ["bun", "apps/desktop/src/install.ts", "install", "--in-place", bundle],
  ]);
  // A rebuild names its own bound: the shared CLI timeout would kill a slow packager while the
  // work it started continues, and the journal would say a step failed that went on to finish.
  expect(shell.calls.map((c) => c.timeoutSeconds)).toEqual([600, 600]);
});

test("already up to date: nothing runs and no journal is written", async () => {
  await clearJournal();
  const f = await fixture("fresh");
  const shell = fakeShell();
  const start = await run(shell, startUpdate(options(f)));
  expect(start._tag).toBe("AlreadyUpToDate");
  expect(start.status.behind).toBe(0);
  expect(start.status.progress).toBeNull();
  expect(shell.calls).toEqual([]);
  expect(await journal()).toBeNull();
});

test("a failed step stops the run; Try again picks up what is left", async () => {
  await clearJournal();
  const f = await fixture("resume");
  const second = await advance(f, "second");
  const failing = fakeShell((cmd) =>
    cmd.join(" ") === "bun install" ? { code: 1, stderr: "boom" } : undefined,
  );
  const first = await settledFailing(() => run(failing, startUpdate(options(f))));
  expect(first.started._tag).toBe("Started");
  expect(first.logged).toEqual(["the update stopped: bun install failed: boom"]);
  let record = first.record;
  expect(record.steps.map((s) => [s.id, s.state])).toEqual([
    ["pull", "done"],
    ["install", "failed"],
    ["reinstall", "waiting"],
  ]);
  expect(record.error).toContain("boom");
  expect(record.finishedAt).toBeDefined();

  // The remote moves on while the run is stopped. The retry finishes the update that was
  // started — the pull its journal records as done is not run again — and the newer version is
  // offered again right after.
  const third = await advance(f, "third");
  const shell = fakeShell();
  const secondStart = await run(shell, startUpdate(options(f)));
  expect(secondStart._tag).toBe("Started");
  record = await settled();
  expect(shell.calls.map((c) => c.cmd)).toEqual([
    ["bun", "install"],
    ["bun", "run", "app:install"],
  ]);
  expect(record.steps.map((s) => [s.id, s.state])).toEqual([
    ["pull", "done"],
    ["install", "done"],
    ["reinstall", "done"],
  ]);
  expect(record.error).toBeUndefined();
  expect(await headOf(f.app)).toBe(second);
  const status = await run(fakeShell(), updateStatus(options(f)));
  expect(status.behind).toBe(1);
  expect(status.commits[0]?.sha).toBe(third);
});

test("a second update while one runs is refused, not raced", async () => {
  await clearJournal();
  const f = await fixture("busy");
  await advance(f, "second");
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const inner = fakeShell();
  const gated: FakeShell = {
    calls: inner.calls,
    run: (cmd, opts) =>
      Effect.andThen(
        Effect.promise(() => gate),
        inner.run(cmd, opts),
      ),
  };
  // The start answers at once; the background run is held at the first Bun command.
  const started = await run(gated, startUpdate(options(f)));
  expect(started._tag).toBe("Started");
  await waitFor(
    "the update to reach the install step",
    async () => (await journal())?.steps.some((s) => s.id === "install" && s.state === "running") === true,
    budget(30_000),
  );
  const second = await run(fakeShell(), Effect.result(startUpdate(options(f))));
  expect(second._tag).toBe("Failure");
  if (second._tag === "Failure") expect(second.failure._tag).toBe("UpdateBusy");
  release();
  const record = await settled();
  expect(record.steps.map((s) => s.state)).toEqual(["done", "done", "done"]);
  expect(inner.calls.map((c) => c.cmd)).toEqual([
    ["bun", "install"],
    ["bun", "run", "app:install"],
  ]);
});

test("an interrupted run is closed at startup and says so", async () => {
  await clearJournal();
  await Bun.write(
    journalPath(),
    JSON.stringify({
      startedAt: new Date().toISOString(),
      steps: [
        { id: "pull", label: "pull the latest code", state: "done" },
        { id: "install", label: "install dependencies", state: "running" },
        { id: "reinstall", label: "rebuild and reinstall the app", state: "waiting" },
      ],
    }),
  );
  await Effect.runPromise(closeInterruptedUpdate());
  const record = await journal();
  expect(record?.steps.map((s) => s.state)).toEqual(["done", "failed", "waiting"]);
  expect(record?.steps[1]?.detail).toBe("the update was interrupted");
  expect(record?.error).toBe("the update was interrupted");
  expect(record?.finishedAt).toBeDefined();
});

test("worktrees are listed on both main and linked worktrees, even when off the default branch", async () => {
  await clearJournal();
  const f = await fixture("worktrees-list");
  const linked = join(f.tmp, "wt-feature");
  await git(["worktree", "add", "-q", "-b", "feature-x", linked], f.app);

  // From main checkout: eligible for auto-update and both worktrees listed.
  const fromMain = await run(fakeShell(), updateStatus(options(f)));
  expect(fromMain.eligible).toBe(true);
  expect(fromMain.worktrees?.length).toBe(2);
  expect(fromMain.worktrees?.[0]).toMatchObject({ branch: "main", main: true, current: true });
  expect(fromMain.worktrees?.[1]).toMatchObject({ branch: "feature-x", main: false, current: false });

  // From linked worktree: not eligible for auto-update, but worktrees are still listed so the user
  // can switch back to main or another worktree.
  const fromLinked = await run(fakeShell(), updateStatus({ root: linked, app: true }));
  expect(fromLinked.eligible).toBe(false);
  expect(fromLinked.reason).toBe("not on the main branch");
  expect(fromLinked.worktrees?.length).toBe(2);
  expect(fromLinked.worktrees?.[0]).toMatchObject({ branch: "main", main: true, current: false });
  expect(fromLinked.worktrees?.[1]).toMatchObject({ branch: "feature-x", main: false, current: true });
});

test("install from another worktree runs bun install and app:install there, without git pull", async () => {
  await clearJournal();
  const f = await fixture("worktree-install");
  const linked = join(f.tmp, "wt-feature");
  await git(["worktree", "add", "-q", "-b", "feature-y", linked], f.app);

  const shell = fakeShell();
  const opened = await run(shell, startWorktreeInstall(options(f), { path: linked, extensions: false }));
  expect(opened.progress?.steps.map((s) => [s.id, s.state])).toEqual([
    ["install", "waiting"],
    ["reinstall", "waiting"],
  ]);
  const record = await settled();
  expect(record.steps.map((s) => [s.id, s.state])).toEqual([
    ["install", "done"],
    ["reinstall", "done"],
  ]);
  expect(record.error).toBeUndefined();
  expect(shell.calls.map((c) => c.cmd)).toEqual([
    ["bun", "install"],
    ["bun", "run", "app:install"],
  ]);
  expect(shell.calls.every((c) => c.cwd?.endsWith("wt-feature"))).toBe(true);
  const status = await run(fakeShell(), updateStatus(options(f)));
  expect(status.restartPending).toBe(true);
  expect(status.installingWorktree).toBeDefined();
});

test("worktree install optionally repoints already-installed global extensions", async () => {
  await clearJournal();
  const f = await fixture("worktree-ext");
  const linked = join(f.tmp, "wt-ext");
  await git(["worktree", "add", "-q", "-b", "feature-ext", linked], f.app);

  const opencodeDir = join(f.tmp, "opencode-plugins");
  const antigravityDir = join(f.tmp, "agy-plugins");
  // Detection reads only that each plugin entry is a symlink; where in the checkout it points does
  // not matter, so the targets are stand-ins for the integrations' plugin files.
  const agyTarget = join(f.app, "antigravity-plugin");
  await mkdir(opencodeDir, { recursive: true });
  await mkdir(antigravityDir, { recursive: true });
  await mkdir(agyTarget, { recursive: true });
  await symlink(join(f.app, "opencode-plugin.ts"), join(opencodeDir, "corvi.ts"));
  await symlink(agyTarget, join(antigravityDir, "corvi"));

  const opts: AppUpdateOptions = {
    ...options(f),
    extensionDirs: { opencode: opencodeDir, antigravity: antigravityDir },
  };
  const status = await run(fakeShell(), updateStatus(opts));
  expect(status.installedExtensions).toEqual(["opencode", "antigravity"]);

  const shell = fakeShell();
  await run(shell, startWorktreeInstall(opts, { path: linked, extensions: true }));
  const record = await settled();
  expect(record.steps.map((s) => [s.id, s.state])).toEqual([
    ["install", "done"],
    ["reinstall", "done"],
    ["extensions", "done"],
  ]);
  expect(shell.calls.map((c) => c.cmd)).toEqual([
    ["bun", "install"],
    ["bun", "run", "app:install"],
    [
      "env",
      `OPENCODE_PLUGIN_DIR=${opencodeDir}`,
      `ANTIGRAVITY_PLUGIN_DIR=${antigravityDir}`,
      "bun",
      "scripts/extension.ts",
      "install:opencode",
    ],
    [
      "env",
      `OPENCODE_PLUGIN_DIR=${opencodeDir}`,
      `ANTIGRAVITY_PLUGIN_DIR=${antigravityDir}`,
      "bun",
      "scripts/extension.ts",
      "install:antigravity",
    ],
  ]);
});

test("update now repoints every linked global extension, a dangling one included", async () => {
  await clearJournal();
  const f = await fixture("update-ext");
  await advance(f, "second");
  const opencodeDir = join(f.tmp, "opencode-plugins");
  const antigravityDir = join(f.tmp, "agy-plugins");
  await mkdir(opencodeDir, { recursive: true });
  await mkdir(antigravityDir, { recursive: true });
  // agy's link points into a worktree that was removed: it dangles, and is repaired all the same.
  await symlink(join(f.tmp, "removed-worktree", "plugin"), join(antigravityDir, "corvi"));
  const opts: AppUpdateOptions = {
    ...options(f),
    extensionDirs: { opencode: opencodeDir, antigravity: antigravityDir },
  };
  const shell = fakeShell();
  const start = await run(shell, startUpdate(opts));
  expect(start._tag).toBe("Started");
  const record = await settled();
  expect(record.steps.map((s) => [s.id, s.state])).toEqual([
    ["pull", "done"],
    ["install", "done"],
    ["reinstall", "done"],
    ["extensions", "done"],
  ]);
  // opencode was never installed, so it is not installed now.
  expect(shell.calls.map((c) => c.cmd)).toEqual([
    ["bun", "install"],
    ["bun", "run", "app:install"],
    [
      "env",
      `OPENCODE_PLUGIN_DIR=${opencodeDir}`,
      `ANTIGRAVITY_PLUGIN_DIR=${antigravityDir}`,
      "bun",
      "scripts/extension.ts",
      "install:antigravity",
    ],
  ]);
});

test("worktree install with bundle replaces that bundle in place (macOS)", async () => {
  await clearJournal();
  const f = await fixture("worktree-bundle");
  const linked = join(f.tmp, "wt-mac");
  await git(["worktree", "add", "-q", "-b", "feature-mac", linked], f.app);

  const shell = fakeShell();
  const bundle = "/tmp/Corvi Sandbox.app";
  await run(shell, startWorktreeInstall({ ...options(f), bundle }, { path: linked, extensions: false }));
  const record = await settled();
  expect(record.steps.map((s) => s.state)).toEqual(["done", "done"]);
  expect(shell.calls.map((c) => c.cmd)).toEqual([
    ["bun", "install"],
    ["bun", "apps/desktop/src/install.ts", "install", "--in-place", bundle],
  ]);
});

test("Update now after a failed worktree install starts fresh instead of reusing worktree steps", async () => {
  await clearJournal();
  const f = await fixture("worktree-then-update");
  await advance(f, "second");

  const failing = fakeShell((cmd) =>
    cmd.join(" ") === "bun run app:install" ? { code: 1, stderr: "wt fail" } : undefined,
  );
  const failed = await settledFailing(() =>
    run(failing, startWorktreeInstall(options(f), { path: f.app, extensions: false })),
  );
  expect(failed.record.error).toContain("wt fail");
  expect(failed.logged).toEqual(["the install stopped: bun run app:install failed: wt fail"]);

  // Starting a normal upstream update does not reuse the failed worktree journal's steps.
  const shell = fakeShell();
  const start = await run(shell, startUpdate(options(f)));
  expect(start._tag).toBe("Started");
  expect(start.status.progress?.steps.map((s) => [s.id, s.state])).toEqual([
    ["pull", "waiting"],
    ["install", "waiting"],
    ["reinstall", "waiting"],
  ]);
  const record = await settled();
  expect(record.steps.map((s) => [s.id, s.state])).toEqual([
    ["pull", "done"],
    ["install", "done"],
    ["reinstall", "done"],
  ]);
  expect(shell.calls.map((c) => c.cmd)).toEqual([
    ["bun", "install"],
    ["bun", "run", "app:install"],
  ]);
});

test("a start the moment the journal reads finished is not refused as busy", async () => {
  await clearJournal();
  const f = await fixture("start-after-finish");
  const install = (): ReturnType<typeof startWorktreeInstall> =>
    startWorktreeInstall(options(f), { path: f.app, extensions: false });

  // A run that finishes: the next start, sent as soon as the journal says so, is let in. The gap
  // this guards against is short, so the run and its follower go round a few times.
  await run(fakeShell(), install());
  for (let round = 0; round < 10; round++) {
    expect((await finishedTheMomentItIs()).error).toBeUndefined();
    const next = await run(fakeShell(), Effect.result(install()));
    expect(next._tag).toBe("Success");
  }

  // A run whose step fails: the same holds for its failed ending.
  await finishedTheMomentItIs();
  const failing = fakeShell((cmd) =>
    cmd.join(" ") === "bun run app:install" ? { code: 1, stderr: "boom" } : undefined,
  );
  const afterFailed = await settledFailing(async () => {
    await run(failing, install());
    expect((await finishedTheMomentItIs()).error).toContain("boom");
    return await run(fakeShell(), Effect.result(install()));
  });
  expect(afterFailed.started._tag).toBe("Success");
  expect(afterFailed.logged).toEqual(["the install stopped: bun run app:install failed: boom"]);
});

test("worktree install refuses paths outside the repository and resumes failed steps on retry", async () => {
  await clearJournal();
  const f = await fixture("worktree-guard");
  const outside = join(f.tmp, "not-a-worktree");
  await mkdir(outside, { recursive: true });

  const refused = await run(
    fakeShell(),
    Effect.result(startWorktreeInstall(options(f), { path: outside, extensions: false })),
  );
  expect(refused._tag).toBe("Failure");
  if (refused._tag === "Failure") {
    expect(refused.failure._tag).toBe("UpdateRefused");
  }

  // Reinstalling the current worktree is allowed and resumes from the failed step on retry.
  const failing = fakeShell((cmd) =>
    cmd.join(" ") === "bun run app:install" ? { code: 1, stderr: "pack boom" } : undefined,
  );
  const failed = await settledFailing(() =>
    run(failing, startWorktreeInstall(options(f), { path: f.app, extensions: false })),
  );
  expect(failed.logged).toEqual(["the install stopped: bun run app:install failed: pack boom"]);
  let record = failed.record;
  expect(record.steps.map((s) => [s.id, s.state])).toEqual([
    ["install", "done"],
    ["reinstall", "failed"],
  ]);

  const retryShell = fakeShell();
  await run(retryShell, startWorktreeInstall(options(f), { path: f.app, extensions: false }));
  record = await settled();
  expect(record.steps.map((s) => [s.id, s.state])).toEqual([
    ["install", "done"],
    ["reinstall", "done"],
  ]);
  expect(retryShell.calls.map((c) => c.cmd)).toEqual([["bun", "run", "app:install"]]);
});

/** The app's checkout with the Android build in it, where the build leaves the app, and a paired phone. */
const withAndroid = async (
  label: string,
  body: (f: Fixture, opts: AppUpdateOptions & { readonly androidDir: string }) => Promise<void>,
): Promise<void> => {
  await clearJournal();
  const f = await fixture(label);
  await mkdir(join(f.seed, "apps/android/src"), { recursive: true });
  await Bun.write(join(f.seed, "apps/android/src/build.ts"), "");
  await git(["add", "."], f.seed);
  await advance(f, "the Android app");
  await git(["pull", "-q"], f.app);
  const androidDir = join(f.tmp, "android");
  await mkdir(androidDir);
  await Bun.write(join(androidDir, ANDROID_OFFER_FILE), "an earlier app");
  const phone = { id: "phone", name: "Pixel", tokenHash: "x", createdAt: "2026-12-01T00:00:00Z" };
  await withRuntimeConfig({ devices: [phone] }, () => body(f, { ...options(f), androidDir }));
};

const ANDROID_CHECK = ["bun", "apps/android/src/build.ts", "--check"];

test("both plans end with the Android app, built where phones are offered it", async () => {
  await withAndroid("android-plan", async (f, opts) => {
    await advance(f, "next");
    const build = ["bun", "apps/android/src/build.ts", "--offer", opts.androidDir];
    const shell = fakeShell();
    await run(shell, startUpdate(opts));
    let record = await settled();
    expect(record.steps.map((s) => [s.id, s.state])).toEqual([
      ["pull", "done"],
      ["install", "done"],
      ["reinstall", "done"],
      ["android", "done"],
    ]);
    expect(shell.calls.map((c) => c.cmd)).toEqual([
      ANDROID_CHECK,
      ["bun", "install"],
      ["bun", "run", "app:install"],
      build,
    ]);

    const linked = join(f.tmp, "wt-android");
    await git(["worktree", "add", "-q", "-b", "android-x", linked], f.app);
    const fromWorktree = fakeShell();
    await run(fromWorktree, startWorktreeInstall(opts, { path: linked }));
    record = await settled();
    expect(record.steps.map((s) => s.id)).toEqual(["install", "reinstall", "android"]);
    expect(fromWorktree.calls.at(-1)?.cmd).toEqual(build);
    expect(fromWorktree.calls.at(-1)?.cwd).toEndWith("wt-android");
  });
});

test("the Android app is left out without its tools, without a paired device, and without its source", async () => {
  await withAndroid("android-without", async (f, opts) => {
    const steps = async (shell: FakeShell, path = f.app): Promise<string[]> => {
      await run(shell, startWorktreeInstall(opts, { path }));
      return (await settled()).steps.map((s) => s.id);
    };
    const noTools = fakeShell((cmd) =>
      cmd.includes("--check") ? { code: 1, stderr: "no blood" } : undefined,
    );
    expect(await steps(noTools)).toEqual(["install", "reinstall"]);
    // An earlier version's app is not the one this version offers.
    expect(await readdir(opts.androidDir)).toEqual([]);

    const revoked = {
      id: "old",
      name: "Pixel",
      tokenHash: "x",
      createdAt: "2026-12-01T00:00:00Z",
      revokedAt: "2026-12-02T00:00:00Z",
    };
    await withRuntimeConfig({ devices: [revoked] }, async () => {
      expect(await steps(fakeShell())).toEqual(["install", "reinstall"]);
    });

    const before = join(f.tmp, "wt-before");
    await git(["worktree", "add", "-q", "-b", "before", before, "HEAD~1"], f.app);
    expect(await steps(fakeShell(), before)).toEqual(["install", "reinstall"]);
  });
});

test("an Android app that cannot be built does not stop the update, and nothing is offered", async () => {
  await withAndroid("android-fails", async (f, opts) => {
    const failing = fakeShell((cmd) =>
      cmd.includes("--offer") ? { code: 1, stderr: `no such type\n${"x".repeat(5000)}` } : undefined,
    );
    await run(failing, startWorktreeInstall(opts, { path: f.app }));
    const record = await settled();
    expect(record.steps.map((s) => [s.id, s.state])).toEqual([
      ["install", "done"],
      ["reinstall", "done"],
      ["android", "failed"],
    ]);
    expect(record.steps[2]?.detail).toContain("no such type");
    expect(record.steps[2]?.detail?.length).toBeLessThan(600);
    expect(record.error).toBeUndefined();
    const status = await run(fakeShell(), updateStatus(opts));
    expect(status.restartPending).toBe(true);
    // What was there is not the app of the version that runs after the restart.
    expect(await readdir(opts.androidDir)).toEqual([]);
  });
});

test("an update and an install on a phone wait for each other", async () => {
  await withAndroid("android-busy", async (f, opts) => {
    const onPhone = installOnPhone(opts, { serial: "A1" });
    const update = startWorktreeInstall(opts, { path: f.app });
    for (const [first, held, second] of [
      [update, "install", onPhone],
      [onPhone, "--offer", update],
    ] as const) {
      const gate = Promise.withResolvers<void>();
      const inner = fakeShell((cmd) =>
        cmd.includes("--phones")
          ? JSON.stringify([{ serial: "A1", name: "Pixel", allowed: true }])
          : undefined,
      );
      const gated: FakeShell = {
        calls: inner.calls,
        run: (cmd, how) =>
          cmd.includes(held)
            ? Effect.andThen(
                Effect.promise(() => gate.promise),
                inner.run(cmd, how),
              )
            : inner.run(cmd, how),
      };
      await run<unknown, unknown>(gated, first);
      const refused = await run<{ _tag: string; failure?: unknown }, unknown>(
        fakeShell(),
        Effect.result<unknown, unknown, Repositories>(second),
      );
      expect(refused.failure).toBeInstanceOf(UpdateBusy);
      gate.resolve();
      // Let in again once the first is done.
      await waitFor("the guard to be free", async () => {
        const token = await run(fakeShell(), Effect.result(takeGuard()));
        if (token._tag === "Success") await run(fakeShell(), releaseGuard(token.success));
        return token._tag === "Success";
      });
    }
  });
});
