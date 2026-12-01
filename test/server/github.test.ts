import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { Effect, Option, Result, Layer } from "effect";
import { TestClock } from "effect/testing";
import { gh, refusalNow } from "@corvi/github/rate-limit";
import { checkItems } from "@corvi/github/checks";
import github from "@corvi/github";
import {
  cachedReadiness,
  createPr,
  headRef,
  mergePr,
  mergeReadiness,
  prSummary,
  readiness,
  repoFromUrl,
  waitingOnYou,
  type MergeReadiness,
} from "@corvi/github/client";
import { prItem } from "@corvi/github/widget";
import {
  closeIssueOnComplete,
  createIssue,
  githubIssuesDescriptionSection,
  githubIssuesTitleSource,
  listIssues,
  nameWithOwner,
  planIssueClose,
  repoFromRemote,
  viewIssue,
} from "@corvi/github/issues";
import githubIssues from "@corvi/github/issues";
import { refOf } from "@corvi/contracts/integrations/github-issues";
import { runtimeCache } from "../../apps/server/src/capabilities/runtime.ts";
import { Shell } from "@corvi/shell";
import { Workspace as WorkspaceTag } from "@corvi/contracts/workspace";
import type { Capabilities } from "../../apps/server/src/integrations/api/capabilities.ts";
import {
  BusLive,
  CacheLive,
  ChangesLive,
  GitFactsLive,
  SettingsLive,
  capabilitiesLayer,
  extensionStoreLayer,
} from "../../apps/server/src/integrations/services.ts";
import { createChange, readChange, writeChange } from "../../apps/server/src/change/server/index.ts";
import { workspaceById } from "../../apps/server/src/workspace/server/index.ts";
import type { ShellResult } from "../../apps/server/src/capabilities/shell.ts";
import type { Change } from "@corvi/changes/record";
import {
  checkoutsOf,
  fakeShell,
  forgetRateLimit,
  runSwr,
  runWithShell,
  runWithShellWithTestClock,
  testTempDir,
  type FakeShell,
  failureOf,
} from "../helpers.ts";

/**
 * `@corvi/github/client` and the github-issues extension, driven through the fake-Shell
 * seam. The core functions reach `gh` and `git` through `sh`, which prefers a Shell in context;
 * the extension functions take the `Shell` and `Cache` services directly, so the layers below
 * provide the whole capability union with a scripted Shell in place of the live one.
 */

beforeEach(() => {
  runtimeCache().clear();
  // The gh gate outlives a file in a worker: a rate limit another file scripted must not refuse
  // this one's commands.
  forgetRateLimit();
});

// The link route writes the change record, so its tests own a change root of their own — a
// store write must never reach whatever root the rest of the run points at.
let linkRoot: string;

beforeAll(async () => {
  linkRoot = await testTempDir("gh-link");
  process.env.CORVI_ROOT = join(linkRoot, "changes");
});

afterAll(async () => {
  await rm(linkRoot, { recursive: true, force: true });
});

// --- Drivetrain -------------------------------------------------------------------------------

const change = (over: Partial<Change> = {}): Change => ({
  id: "PROJ-1",
  branch: "feature",
  checkouts: checkoutsOf([]),
  createdAt: "2026-01-01T00:00:00.000Z",
  ...over,
});

const withRef = (repo: string, number: number): Change =>
  change({ extensions: { "github-issues": { repo, number } } });

const withRefId = (id: string, repo: string, number: number): Change =>
  change({ id, branch: id, extensions: { "github-issues": { repo, number } } });

/** A pull request as `gh pr list --json` returns one, with the fields this file reads. */
const pr = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  number: 7,
  title: "Do the thing",
  url: "https://github.com/org/repo/pull/7",
  state: "OPEN",
  isDraft: false,
  reviewDecision: "APPROVED",
  mergeable: "MERGEABLE",
  statusCheckRollup: [{ conclusion: "SUCCESS" }],
  ...over,
});

type GhShellOptions = {
  repo: string;
  branch?: string;
  upstream?: string;
  remoteDefault?: string;
  noRemote?: boolean;
  noWorktree?: boolean;
  prs?: readonly Record<string, unknown>[];
  prListCode?: number;
  prListStderr?: string;
  details?: unknown;
  /** Answer the stacks-preview GraphQL query with a failure, so the retry path is exercised. */
  stackQueryFails?: boolean;
  /** Answers for commands the helper does not know; the shared commands stay scripted. */
  gh?: (line: string) => string | Partial<ShellResult> | undefined;
};

/** A fake Shell that answers the git reads a worktree lookup makes plus `gh pr list`, and
 * hands anything else to `opts.gh`. Each test uses its own repo path, because git's default
 * branch is memoized per repository. */
const ghShell = (opts: GhShellOptions): FakeShell => {
  const branch = opts.branch ?? "feature";
  const upstream = opts.upstream ?? `origin/${branch}`;
  const remoteDefault = opts.remoteDefault ?? "origin/main";
  // A pull request is looked up by the branch that was pushed, which is the upstream's name
  // unless it lines up with the local branch.
  const head = headRef(branch, upstream, remoteDefault);
  const prLine =
    `gh pr list --head ${head} --state all --limit 1 ` +
    "--json number,title,url,state,isDraft,reviewDecision,mergeable,statusCheckRollup";
  return fakeShell((cmd) => {
    const line = cmd.join(" ");
    const custom = opts.gh?.(line);
    if (custom !== undefined) return custom;
    if (cmd[0] === "git") {
      if (line === "git worktree list --porcelain") {
        return opts.noWorktree ? "" : `worktree ${opts.repo}\nHEAD abc\nbranch refs/heads/${branch}\n`;
      }
      if (line === "git status --porcelain=v2 --branch") {
        return `# branch.head ${branch}\n# branch.upstream ${upstream}\n# branch.ab +0 -0\n`;
      }
      if (line === "git remote") return opts.noRemote ? "" : "origin";
      if (line === "git symbolic-ref --quiet --short refs/remotes/origin/HEAD") {
        return remoteDefault;
      }
      if (line === `git rev-parse --abbrev-ref --symbolic-full-name ${branch}@{upstream}`) {
        return upstream;
      }
      return undefined;
    }
    if (cmd[0] === "gh" && cmd[1] === "api" && cmd[2] === "graphql") {
      // `shSoft` is handed a non-zero code, which makes readDetails ask again without the
      // stack fields; the second query has no "stack" in it.
      if (opts.stackQueryFails && cmd[4]?.includes("stack")) {
        return { code: 1, stderr: "stack not available" };
      }
      return JSON.stringify(opts.details ?? { data: {} });
    }
    if (line === prLine) {
      return opts.prListCode
        ? { code: opts.prListCode, stderr: opts.prListStderr ?? "gh pr list failed" }
        : JSON.stringify(opts.prs ?? []);
    }
    return undefined;
  });
};

/** Run a core github.ts effect with a fake Shell, capturing a failure instead of rejecting. */
const runEither = <A, E, R>(shell: FakeShell, effect: Effect.Effect<A, E, R>): Promise<Result.Result<A, E>> =>
  Effect.runPromise(
    Effect.result(
      Effect.provide(
        effect as Effect.Effect<A, E, never>,
        Layer.mergeAll(
          Layer.succeed(Shell, shell),
          Layer.succeed(WorkspaceTag, workspaceById(undefined)),
          CacheLive,
          SettingsLive,
          ChangesLive,
          GitFactsLive,
        ),
      ),
    ),
  );

/** Everything an extension effect may require, with the scripted Shell in place of the live one. */
const extLayer = (shell: FakeShell): Layer.Layer<Capabilities> =>
  Layer.mergeAll(
    Layer.succeed(Shell, shell),
    CacheLive,
    SettingsLive,
    BusLive,
    ChangesLive,
    GitFactsLive,
    Layer.succeed(WorkspaceTag, workspaceById(undefined)),
    extensionStoreLayer("test"),
  );

const runExtension = <A, E>(shell: FakeShell, effect: Effect.Effect<A, E, Capabilities>): Promise<A> =>
  Effect.runPromise(Effect.provide(effect, extLayer(shell)));

const runExtensionEither = <A, E>(
  shell: FakeShell,
  effect: Effect.Effect<A, E, Capabilities>,
): Promise<Result.Result<A, E>> => Effect.runPromise(Effect.result(Effect.provide(effect, extLayer(shell))));

test("an existing remote-qualified selection looks up the PR for its attached local branch", async () => {
  const repo = await testTempDir("gh-existing-branch");
  try {
    const shell = ghShell({
      repo,
      prs: [pr()],
      gh: (line) => {
        if (line === "git rev-parse --show-toplevel") return repo;
        if (line === "git rev-parse --git-dir" || line === "git rev-parse --git-common-dir") return ".git";
        if (line.startsWith("git for-each-ref --format="))
          return "refs/heads/feature\trefs/remotes/origin/feature\t\nrefs/remotes/origin/feature\t\t\n";
        return undefined;
      },
    });
    const selected = change({
      checkouts: [{ path: repo, location: "new", branch: { kind: "existing", name: "origin/feature" } }],
    });
    expect(await runWithShell(shell, prSummary(selected, repo))).toMatchObject({ number: 7 });
    expect(shell.calls.some((call) => call.cmd.join(" ").startsWith("gh pr list --head feature "))).toBe(
      true,
    );
    expect(shell.calls.some((call) => call.cmd.join(" ").includes("origin/feature@{upstream}"))).toBe(false);
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

// --- Pure decisions ---------------------------------------------------------------------------

test("readiness: an unresolved comment keeps its tone when the pull request also conflicts", () => {
  // Conflicts win the words, but comments win the tone: they are the thing asking for a person.
  expect(readiness({ mergeable: "CONFLICTING" }, 1)).toEqual({
    text: "1 unresolved comment · conflicts",
    tone: "warn",
  });
  expect(readiness({ mergeable: "CONFLICTING" }, 2)).toEqual({
    text: "2 unresolved comments · conflicts",
    tone: "warn",
  });
  // Without comments the conflict's own error tone stands.
  expect(readiness({ mergeable: "CONFLICTING" })).toEqual({ text: "conflicts", tone: "error" });
  // Approved with open threads is approved, not ready to merge.
  expect(readiness({ reviewDecision: "APPROVED" }, 1)).toEqual({
    text: "1 unresolved comment · approved",
    tone: "warn",
  });
  expect(readiness({ reviewDecision: "CHANGES_REQUESTED" }, 2)).toEqual({
    text: "2 unresolved comments · changes requested",
    tone: "warn",
  });
});

test("headRef: an upstream with no branch part falls back to the local branch", () => {
  // No slash to take a name from: `slice(indexOf("/") + 1)` would be the whole string.
  expect(headRef("b", "weird", "origin/main")).toBe("weird");
  // A trailing slash leaves no name at all.
  expect(headRef("b", "origin/", "origin/main")).toBe("b");
  // Tracking the remote's default branch is not a pull request to look for.
  expect(headRef("b", "origin/main", "origin/main")).toBe("b");
  expect(headRef("b", undefined, "origin/main")).toBe("b");
});

test("repoFromUrl: only a pull request URL names a repository", () => {
  expect(repoFromUrl("https://github.com/org/repo/pull/7")).toEqual({ owner: "org", name: "repo" });
  // An issue URL is not a pull request URL, and neither is another host's.
  expect(repoFromUrl("https://github.com/org/repo/issues/7")).toBeUndefined();
  expect(repoFromUrl("https://gitlab.com/org/repo/pull/7")).toBeUndefined();
});

test("waitingOnYou: no readable author is still waiting on you", () => {
  // No comments object at all: the safe answer to "is this yours?" is yes.
  expect(waitingOnYou([{ isResolved: false }], "me")).toBe(1);
  expect(waitingOnYou([{ isResolved: false, comments: { nodes: [{ author: null }] } }], "me")).toBe(1);
  // A resolved thread is done, whoever spoke last.
  expect(waitingOnYou([{ isResolved: true }], undefined)).toBe(0);
});

// --- Our own pull request as the dashboard reads it ------------------------------------------

test("prSummary reads the pull request and counts the threads still waiting on you", async () => {
  const repo = "/repos/summary-threads";
  const shell = ghShell({
    repo,
    prs: [pr()],
    details: {
      data: {
        viewer: { login: "me" },
        repository: {
          pullRequest: {
            reviewThreads: {
              nodes: [
                { isResolved: false, comments: { nodes: [{ author: { login: "reviewer" } }] } },
                { isResolved: false, comments: { nodes: [{ author: { login: "me" } }] } },
                { isResolved: true, comments: { nodes: [{ author: { login: "reviewer" } }] } },
              ],
            },
          },
        },
      },
    },
  });
  expect(await runWithShell(shell, prSummary(change(), repo))).toEqual({
    number: 7,
    unresolved: 1,
    checks: "ok",
  });
});

test("prSummary: a rate-limited threads read is not stored as the answer", async () => {
  const repo = "/repos/summary-gated";
  const reviewThreads = {
    nodes: [{ isResolved: false, comments: { nodes: [{ author: { login: "reviewer" } }] } }],
  };
  let gated = true;
  const shell = ghShell({
    repo,
    prs: [pr()],
    details: { data: { viewer: { login: "me" }, repository: { pullRequest: { reviewThreads } } } },
    gh: (line) => {
      if (line === "gh api rate_limit") {
        return JSON.stringify({
          resources: { graphql: { reset: Math.floor((Date.now() + 30 * 60_000) / 1_000) } },
        });
      }
      // REST's wording from a GraphQL command is still a GraphQL limit: the command's budget is
      // the fallback when the words name none.
      return gated && line.startsWith("gh api graphql")
        ? { code: 1, stderr: "HTTP 403: API rate limit exceeded for 203.0.113.7." }
        : undefined;
    },
  });

  // Gated: the summary says so — a green dot and "no news" would read as a healthy build.
  const gatedSummary = await runWithShell(shell, prSummary(change(), repo));
  expect(gatedSummary).toMatchObject({ number: 7, unresolved: 0, checks: "warn" });
  expect(gatedSummary.detail).toMatch(/^GitHub rate limit reached; resets at \d\d:\d\d UTC/);

  forgetRateLimit();
  gated = false;
  // The gated answer was never stored, so the counts are there at once rather than after the
  // details TTL — and the warning is gone with the gate.
  expect(await runWithShell(shell, prSummary(change(), repo))).toEqual({
    number: 7,
    unresolved: 1,
    checks: "ok",
  });
});

test("prSummary says nothing when there is no worktree or no pull request", async () => {
  const noWt = "/repos/summary-nowt";
  expect(await runWithShell(ghShell({ repo: noWt, noWorktree: true }), prSummary(change(), noWt))).toEqual({
    unresolved: 0,
    checks: "none",
  });

  const noPr = "/repos/summary-nopr";
  expect(await runWithShell(ghShell({ repo: noPr, prs: [] }), prSummary(change(), noPr))).toEqual({
    unresolved: 0,
    checks: "none",
  });
});

test("prSummary: a merged pull request is green and waiting on nobody", async () => {
  const repo = "/repos/summary-merged";
  const shell = ghShell({
    repo,
    prs: [pr({ state: "MERGED", statusCheckRollup: [{ conclusion: "FAILURE" }] })],
  });
  expect(await runWithShell(shell, prSummary(change(), repo))).toEqual({
    number: 7,
    unresolved: 0,
    checks: "ok",
  });
});

test("prSummary colours the dot by the checks and zeroes a closed pull request's threads", async () => {
  const failing = "/repos/summary-failing";
  expect(
    await runWithShell(
      ghShell({
        repo: failing,
        prs: [pr({ statusCheckRollup: [{ conclusion: "FAILURE" }, { state: "PENDING" }] })],
      }),
      prSummary(change(), failing),
    ),
  ).toMatchObject({ checks: "error" });

  const closed = "/repos/summary-closed";
  expect(
    await runWithShell(
      ghShell({ repo: closed, prs: [pr({ state: "CLOSED", reviewDecision: "CHANGES_REQUESTED" })] }),
      prSummary(change(), closed),
    ),
  ).toEqual({ number: 7, unresolved: 0, checks: "ok" });
});

test("prSummary: a draft with no checks is pending, not green", async () => {
  const repo = "/repos/summary-draft";
  const shell = ghShell({ repo, prs: [pr({ isDraft: true, statusCheckRollup: [] })] });
  expect(await runWithShell(shell, prSummary(change(), repo))).toMatchObject({ checks: "pending" });
});

test("prSummary: a gh failure is no answer, not a red card", async () => {
  const repo = "/repos/summary-boom";
  const shell = ghShell({ repo, prListCode: 1, prListStderr: "gh: not logged in\nmore" });
  // The failure is converted to "nothing", so the overview says nothing rather than going red.
  expect(await runWithShell(shell, prSummary(change(), repo))).toEqual({
    unresolved: 0,
    checks: "none",
  });
});

test("prItem: a gh error is the row, using only the first line of stderr", async () => {
  const repo = "/repos/item-error";
  const shell = ghShell({ repo, prListCode: 1, prListStderr: "gh: not logged in\nmore noise" });
  const { item } = await runWithShell(shell, prItem(change(), repo));
  expect(item).toMatchObject({ label: "pull request", detail: "gh: not logged in", state: "error" });
});

test("prItem: a gh error with empty stderr still gets a sentence, not an empty row", async () => {
  // The first line of an empty stderr is `""`, not undefined: the fallback has to be `||`, or
  // the row — and every error built from this message — would be empty. What it says names the
  // command and the exit code, which is what the next diagnosis needs.
  const repo = "/repos/item-silent";
  const shell = ghShell({ repo, prListCode: 1, prListStderr: "" });
  const { item } = await runWithShell(shell, prItem(change(), repo));
  expect(item).toMatchObject({
    label: "pull request",
    detail: "gh pr list exited with code 1",
    state: "error",
  });
});

test("prItem: no worktree and no pull request are different rows", async () => {
  const noWt = "/repos/item-nowt";
  const absent = await runWithShell(ghShell({ repo: noWt, noWorktree: true }), prItem(change(), noWt));
  expect(absent.item).toMatchObject({ detail: "no worktree", state: "none" });

  const none = "/repos/item-nopr";
  const { item } = await runWithShell(ghShell({ repo: none, prs: [] }), prItem(change(), none));
  expect(item.label).toBe("no pull request");
  // The action carries the repository back, which is what the create route is asked with.
  expect(item.actions).toEqual([{ id: "create", label: "Push & create PR", arg: none }]);
});

test("prItem: a draft says so and its open threads colour the detail", async () => {
  const repo = "/repos/item-draft";
  const shell = ghShell({
    repo,
    prs: [pr({ isDraft: true, reviewDecision: "APPROVED" })],
    details: {
      data: {
        viewer: { login: "me" },
        repository: {
          pullRequest: {
            reviewThreads: {
              nodes: [{ isResolved: false, comments: { nodes: [{ author: { login: "them" } }] } }],
            },
          },
        },
      },
    },
  });
  const { item } = await runWithShell(shell, prItem(change(), repo));
  expect(item.detail).toBe("draft · 1 unresolved comment · approved");
  expect(item.detailTone).toBe("warn");
});

test("prItem: a merged pull request is settled and says where the branch was pushed", async () => {
  const repo = "/repos/item-merged";
  const shell = ghShell({
    repo,
    branch: "local-name",
    upstream: "origin/pushed-name",
    prs: [pr({ state: "MERGED" })],
  });
  const { item } = await runWithShell(shell, prItem(change({ branch: "local-name" }), repo));
  expect(item).toMatchObject({
    label: "#7 Do the thing",
    state: "ok",
    detail: "merged · pushed as pushed-name",
  });
});

test("prItem: a stack position is the last thing said", async () => {
  const repo = "/repos/item-stack";
  const shell = ghShell({
    repo,
    prs: [pr({ reviewDecision: "APPROVED" })],
    details: {
      data: {
        viewer: { login: "me" },
        repository: {
          pullRequest: {
            reviewThreads: { nodes: [] },
            stack: { number: 5, size: 3 },
            stackEntry: { position: 2 },
          },
        },
      },
    },
  });
  const { item } = await runWithShell(shell, prItem(change(), repo));
  expect(item.detail).toBe("ready to merge · 2 of 3 in stack #5");
});

test("prItem: a repository without the stacks preview still gets its comment count", async () => {
  const repo = "/repos/item-nostack";
  const shell = ghShell({
    repo,
    stackQueryFails: true,
    prs: [pr({ reviewDecision: "REVIEW_REQUIRED" })],
    details: {
      data: {
        viewer: { login: "me" },
        repository: {
          pullRequest: {
            reviewThreads: {
              nodes: [{ isResolved: false, comments: { nodes: [{ author: { login: "them" } }] } }],
            },
          },
        },
      },
    },
  });
  const { item } = await runWithShell(shell, prItem(change(), repo));
  // The query was retried without the stack fields rather than losing the thread count.
  expect(item.detail).toBe("1 unresolved comment · review required");
});

// --- Merge readiness and merging --------------------------------------------------------------

test("mergeReadiness names every reason a pull request is not ready", async () => {
  const check = async (
    name: string,
    opts: Omit<GhShellOptions, "repo">,
    expected: MergeReadiness,
  ): Promise<void> => {
    const repo = `/repos/${name}`;
    const shell = ghShell({ repo, ...opts });
    expect(await runWithShell(shell, mergeReadiness(change(), repo))).toEqual(expected);
  };

  await check(
    "mr-nowt",
    { noWorktree: true },
    { ready: false, reason: "mr-nowt: no worktree", kind: "forceable" },
  );
  await check(
    "mr-nopr",
    { prs: [] },
    { ready: false, reason: "mr-nopr: no pull request", kind: "forceable" },
  );
  await check("mr-merged", { prs: [pr({ state: "MERGED" })] }, { ready: true, merged: true });
  await check(
    "mr-closed",
    { prs: [pr({ state: "CLOSED" })] },
    {
      ready: false,
      reason: "mr-closed: pull request is closed",
      kind: "forceable",
    },
  );
  await check(
    "mr-draft",
    { prs: [pr({ isDraft: true })] },
    {
      ready: false,
      reason: "mr-draft: pull request is a draft",
      kind: "forceable",
    },
  );
  await check(
    "mr-conflict",
    { prs: [pr({ mergeable: "CONFLICTING" })] },
    {
      ready: false,
      reason: "mr-conflict: conflicts",
      kind: "forceable",
    },
  );
  await check(
    "mr-review",
    { prs: [pr({ reviewDecision: "REVIEW_REQUIRED" })] },
    {
      ready: false,
      reason: "mr-review: not approved (review required)",
      kind: "forceable",
    },
  );
  // A decision GitHub spells with underscores reads as words.
  await check(
    "mr-changes",
    { prs: [pr({ reviewDecision: "CHANGES_REQUESTED" })] },
    {
      ready: false,
      reason: "mr-changes: not approved (changes requested)",
      kind: "forceable",
    },
  );
  // No review decision: the repository requires no review, so the pull request can merge as is.
  await check(
    "mr-noreview",
    { prs: [pr({ reviewDecision: null })] },
    {
      ready: true,
      merged: false,
      number: 7,
    },
  );
  await check("mr-approved", { prs: [pr()] }, { ready: true, merged: false, number: 7 });
});

test("mergeReadiness: a rate limit is a hard verdict, not a failure", async () => {
  const repo = "/repos/mr-limited";
  const shell = ghShell({
    repo,
    prs: [pr()],
    prListCode: 1,
    prListStderr: "GraphQL: API rate limit already exceeded for user ID 13013300.",
  });

  const verdict = await runWithShell(shell, mergeReadiness(change(), repo));
  // A fact about the token rather than the repository: the sentence stands alone — no repository
  // prefix — and no acknowledgement waives it.
  expect(verdict).toMatchObject({ ready: false, kind: "hard" });
  if (!verdict.ready) {
    expect(verdict.reason).toMatch(
      /^GitHub rate limit reached; resets at \d\d:\d\d UTC \(in (a minute|\d+ minutes)\)$/,
    );
  }

  // The poll's read is refused the same way and answers the same; its own change id keeps the
  // display cache empty, so it really does ask.
  forgetRateLimit();
  expect(await runWithShell(shell, cachedReadiness(change({ id: "PROJ-2" }), repo))).toMatchObject({
    ready: false,
    kind: "hard",
  });
  forgetRateLimit();
});

test("prItem: a warm display read under a shut gate keeps its number and says the limit", async () => {
  const repo = "/repos/item-warm";
  // A healthy read warms the display entry the cards poll.
  const shell = ghShell({ repo, prs: [pr()] });
  expect(await runWithShell(shell, prItem(change(), repo))).toMatchObject({ number: 7 });

  // The token runs out on a live read; the display entry is still warm and pre-limit.
  const limited = ghShell({
    repo,
    prs: [pr()],
    prListCode: 1,
    prListStderr: "GraphQL: API rate limit already exceeded for user ID 13013300.",
  });
  expect(await runWithShell(limited, mergeReadiness(change(), repo))).toMatchObject({
    ready: false,
    kind: "hard",
  });

  const warm = await runWithShell(shell, prItem(change(), repo));
  // The number survives — the repository row uses it to ask for the checks — and the sentence
  // stands where the comment count would have been.
  expect(warm.number).toBe(7);
  expect(warm.item).toMatchObject({
    label: "#7 Do the thing",
    url: "https://github.com/org/repo/pull/7",
    state: "warn",
  });
  expect(warm.item.detail).toMatch(/^GitHub rate limit reached; resets at \d\d:\d\d UTC/);

  // So the repository's row still carries the checks' warn row beneath it.
  const card = github.cards[0]!;
  const rows = await runWithShell(shell, card.repoStatus!(change({ checkouts: checkoutsOf([repo]) }), repo));
  const prRow = rows[0]!.children![0]!;
  expect(prRow).toMatchObject({ state: "warn", label: "#7 Do the thing" });
  expect(prRow.children?.[0]).toMatchObject({ label: "checks", state: "warn" });
  forgetRateLimit();
});

test("prItem: a gated read is an error row with the limit's sentence", async () => {
  const repo = "/repos/item-gated";
  const shell = ghShell({
    repo,
    prs: [pr()],
    prListCode: 1,
    prListStderr: "GraphQL: API rate limit already exceeded for user ID 13013300.",
  });

  const { item } = await runWithShell(shell, prItem(change(), repo));
  // Not a blank row, and not "nothing is wrong": what happened, in GitHub's own sentence.
  expect(item.label).toBe("pull request");
  expect(item.state).toBe("error");
  expect(item.detail).toMatch(/^GitHub rate limit reached; resets at \d\d:\d\d UTC/);
  forgetRateLimit();
});

test("cachedReadiness: a warm display read does not outlive the token", async () => {
  const repo = "/repos/mr-warm";
  // A healthy read first: this is the state the bug happens in — a warm `shownPr` entry.
  const healthy = ghShell({ repo, prs: [pr()] });
  expect(await runWithShell(healthy, cachedReadiness(change(), repo))).toEqual({
    ready: true,
    merged: false,
    number: 7,
  });

  // Then the token runs out on a live read, which leaves the display cache warm and correct as of
  // before the limit.
  const limited = ghShell({
    repo,
    prs: [pr()],
    prListCode: 1,
    prListStderr: "GraphQL: API rate limit already exceeded for user ID 13013300.",
  });
  expect(await runWithShell(limited, mergeReadiness(change(), repo))).toMatchObject({
    ready: false,
    kind: "hard",
  });
  expect(
    limited.calls.some(
      (call) =>
        call.cmd.join(" ") ===
        "gh pr list --head feature --state all --limit 1 --json number,title,url,state,isDraft,reviewDecision,mergeable,statusCheckRollup",
    ),
  ).toBe(true);

  // The poll must not answer "ready" from the warm entry while the gate is shut — and it must not
  // ask GitHub, nor even read the cache, to know it.
  const askedBefore = healthy.calls.length;
  const polled = await runWithShell(healthy, cachedReadiness(change(), repo));
  expect(polled).toMatchObject({ ready: false, kind: "hard" });
  if (!polled.ready) {
    expect(polled.reason).toMatch(/^GitHub rate limit reached; resets at \d\d:\d\d UTC/);
  }
  expect(healthy.calls).toHaveLength(askedBefore);

  // An explicit retry opens the gate, and the same change polls the display read again.
  forgetRateLimit();
  expect(await runWithShell(healthy, cachedReadiness(change(), repo))).toEqual({
    ready: true,
    merged: false,
    number: 7,
  });
});

test("cachedReadiness: a shut REST budget leaves the GraphQL display read alone", async () => {
  const repo = "/repos/mr-core-gate";
  const shell = ghShell({
    repo,
    prs: [pr()],
    gh: (line) => {
      if (line === "gh api rate_limit") {
        return JSON.stringify({
          resources: { core: { reset: Math.floor((Date.now() + 20 * 60_000) / 1_000) } },
        });
      }
      return line === "gh api repos/org/repo"
        ? { code: 1, stderr: "HTTP 403: API rate limit exceeded for 203.0.113.7." }
        : undefined;
    },
  });

  // Spending the REST budget shuts `core` — and nothing else matters to a readiness check, which
  // reads through GraphQL.
  expect(await runEither(shell, gh(["gh", "api", "repos/org/repo"]))).toMatchObject({
    _tag: "Failure",
  });
  const [core, graphql] = await runWithShell(shell, Effect.all([refusalNow("core"), refusalNow("graphql")]));
  expect(Option.isSome(core)).toBe(true);
  expect(Option.isNone(graphql)).toBe(true);

  // The poll still reads the display answer, and says so.
  expect(await runWithShell(shell, cachedReadiness(change(), repo))).toEqual({
    ready: true,
    merged: false,
    number: 7,
  });
  expect(shell.calls.map((call) => call.cmd.join(" ")).some((line) => line.startsWith("gh pr list"))).toBe(
    true,
  );
  forgetRateLimit();
});

test("a repository without the stacks preview pays two queries per details refresh", async () => {
  const repo = "/repos/details-preview";
  // The preview query fails and the retry without the stack fields answers: the shape a repository
  // whose stacks preview is off gives every time.
  const shell = ghShell({ repo, prs: [pr()], stackQueryFails: true, details: { data: {} } });
  const details = (): number =>
    shell.calls.map((call) => call.cmd.join(" ")).filter((line) => line.startsWith("gh api graphql")).length;

  const read = Effect.gen(function* () {
    yield* prSummary(change(), repo);
    // A stale read refreshes on a fiber of its own; give it its turn before the clock moves.
    for (let turn = 0; turn < 8; turn++) yield* Effect.yieldNow;
  });

  await runWithShellWithTestClock(
    shell,
    Effect.gen(function* () {
      yield* read;
      expect(details()).toBe(2);

      // Still inside the two minutes: no refresh, so no second pair.
      yield* TestClock.adjust(119_000);
      yield* read;
      expect(details()).toBe(2);

      // Past it: one refresh, which is two queries again.
      yield* TestClock.adjust(1_000);
      yield* read;
      expect(details()).toBe(4);
    }),
  );
});

test("the display TTLs are the numbers the traffic notes claim", async () => {
  const repo = "/repos/ttl";
  const shell = ghShell({ repo, prs: [pr()], details: { data: {} } });
  const asked = (prefix: string): number =>
    shell.calls.map((call) => call.cmd.join(" ")).filter((line) => line.startsWith(prefix)).length;

  const read = Effect.gen(function* () {
    yield* prSummary(change(), repo);
    yield* checkItems(change(), repo, 7);
    // A stale read refreshes on a fiber of its own; give it its turn before the clock moves.
    for (let turn = 0; turn < 8; turn++) yield* Effect.yieldNow;
  });

  await runWithShellWithTestClock(
    shell,
    Effect.gen(function* () {
      yield* read;
      expect(asked("gh pr list")).toBe(1);
      expect(asked("gh api graphql")).toBe(1);
      expect(asked("gh pr checks")).toBe(1);

      // 25 s: past the old 20 s, inside the pull request's 30 s.
      yield* TestClock.adjust(25_000);
      yield* read;
      expect(asked("gh pr list")).toBe(1);
      // 35 s: past it.
      yield* TestClock.adjust(10_000);
      yield* read;
      expect(asked("gh pr list")).toBe(2);

      // 55 s is still inside the checks' minute; 65 s is past it.
      yield* TestClock.adjust(20_000);
      yield* read;
      expect(asked("gh pr checks")).toBe(1);
      yield* TestClock.adjust(10_000);
      yield* read;
      expect(asked("gh pr checks")).toBe(2);

      // 115 s is still inside the details' two minutes; 125 s is past it.
      yield* TestClock.adjust(50_000);
      yield* read;
      expect(asked("gh api graphql")).toBe(1);
      yield* TestClock.adjust(10_000);
      yield* read;
      expect(asked("gh api graphql")).toBe(2);
    }),
  );
});

test("cachedReadiness reads the display answer the cards already have", async () => {
  const repo = "/repos/mr-cached";
  const shell = ghShell({ repo, prs: [pr()] });

  const first = await runWithShell(shell, cachedReadiness(change(), repo));
  const second = await runWithShell(shell, cachedReadiness(change(), repo));
  expect(first).toEqual({ ready: true, merged: false, number: 7 });
  expect(second).toEqual(first);
  // The display read is shared inside its TTL, so the second poll cost no `gh` at all.
  expect(
    shell.calls.map((c) => c.cmd.join(" ")).filter((line) => line.startsWith("gh pr list")),
  ).toHaveLength(1);
});

test("mergePr: a plain pull request is squash-merged through gh", async () => {
  const repo = "/repos/merge-plain";
  // No stack: `gh repo view` answers with nothing, so the ordinary merge endpoint is used.
  const shell = ghShell({ repo, gh: (line) => (line.startsWith("gh repo view") ? "" : undefined) });
  expect(await runWithShell(shell, mergePr(change(), repo, 7))).toBeUndefined();
  expect(shell.calls.map((c) => c.cmd.join(" "))).toContain("gh pr merge 7 --squash");
});

test("mergePr: a stacked pull request goes through the asynchronous merge", async () => {
  const repo = "/repos/merge-2";
  const shell = ghShell({
    repo,
    gh: (line) => {
      if (line.startsWith("gh repo view")) return "org/repo";
      if (line.startsWith("gh api repos/org/repo/pulls/7")) return JSON.stringify({ stack: { number: 5 } });
      if (line.includes("merge-async")) return JSON.stringify({ status: "enqueued" });
      return undefined;
    },
  });
  // Enqueued is an ending with a note: the queue owns the merge from here.
  expect(await runWithShell(shell, mergePr(change(), repo, 7))).toBe("merge-2 #7: added to the merge queue");
});

test("mergePr: an immediately merged stack reports no note", async () => {
  const repo = "/repos/merge-3";
  const shell = ghShell({
    repo,
    gh: (line) => {
      if (line.startsWith("gh repo view")) return "org/repo";
      if (line.startsWith("gh api repos/org/repo/pulls/7")) return JSON.stringify({ stack: { number: 5 } });
      if (line.includes("merge-async")) return JSON.stringify({ status: "merged" });
      return undefined;
    },
  });
  expect(await runWithShell(shell, mergePr(change(), repo, 7))).toBeUndefined();
});

test("mergePr: a stack that cannot start the merge fails with what GitHub said", async () => {
  const repo = "/repos/merge-4";
  const shell = ghShell({
    repo,
    gh: (line) => {
      if (line.startsWith("gh repo view")) return "org/repo";
      if (line.startsWith("gh api repos/org/repo/pulls/7")) return JSON.stringify({ stack: { number: 5 } });
      if (line.includes("merge-async")) return { code: 1, stdout: "{}", stderr: "refused" };
      return undefined;
    },
  });
  const either = await runEither(shell, mergePr(change(), repo, 7));
  expect(Result.isFailure(either)).toBe(true);
  {
    const failure = failureOf(either);
    expect(failure.message).toContain("could not start the merge of #7");
  }
});

test("mergePr: a gated stack question is the answer, not a guess about stacking", async () => {
  const repo = "/repos/merge-gated-stack";
  const shell = ghShell({
    repo,
    gh: (line) => {
      if (line === "gh api rate_limit") {
        return JSON.stringify({
          resources: { graphql: { reset: Math.floor((Date.now() + 30 * 60_000) / 1_000) } },
        });
      }
      return line.startsWith("gh repo view")
        ? { code: 1, stderr: "HTTP 403: API rate limit exceeded for 203.0.113.7." }
        : undefined;
    },
  });
  const either = await runEither(shell, mergePr(change(), repo, 7));
  expect(Result.isFailure(either)).toBe(true);
  // Not "not stacked, so try squashing": the merge gh would attempt spends the same budget.
  {
    const failure = failureOf(either);
    expect(failure._tag).toBe("GitHubRateLimited");
  }
  expect(shell.calls.map((c) => c.cmd.join(" "))).not.toContain("gh pr merge 7 --squash");
  forgetRateLimit();
});

test("mergePr: a gated confirmation says which merge is unaccounted for", async () => {
  const repo = "/repos/merge-gated-confirm";
  const shell = ghShell({
    repo,
    gh: (line) => {
      if (line.startsWith("gh repo view")) return "org/repo";
      if (line === "gh api repos/org/repo/pulls/7") return JSON.stringify({ stack: { number: 5 } });
      // Accepted, and then the poll loses it, so the merge is confirmed on the pull request — and
      // that question is the one the limit answers.
      if (line.includes("merge-async") && !line.includes("merge-async/")) {
        return JSON.stringify({ status: "pending", details: { uuid: "u1" } });
      }
      if (line.includes("merge-async/u1")) return { code: 1, stderr: "gateway timeout" };
      if (line === "gh api repos/org/repo/pulls/7 -q .merged") {
        return { code: 1, stderr: "HTTP 403: API rate limit exceeded for 203.0.113.7." };
      }
      if (line === "gh api rate_limit") {
        return JSON.stringify({
          resources: { core: { reset: Math.floor((Date.now() + 20 * 60_000) / 1_000) } },
        });
      }
      return undefined;
    },
  });

  const either = await runEither(shell, mergePr(change(), repo, 7));
  expect(Result.isFailure(either)).toBe(true);
  {
    const failure = failureOf(either);
    {
      // Neither "still running" nor "not merged": what is unknown, and when GitHub answers again.
      expect(failure._tag).toBe("BadRequestError");
      expect(failure.message).toMatch(
        /^could not confirm the merge of #7: GitHub rate limit reached; resets at \d\d:\d\d UTC \(in \d+ minutes\)$/,
      );
    }
  }
  forgetRateLimit();
});

test("mergePr: a gated poll says which merge is unaccounted for", async () => {
  const repo = "/repos/merge-gated-poll";
  const shell = ghShell({
    repo,
    gh: (line) => {
      if (line.startsWith("gh repo view")) return "org/repo";
      if (line === "gh api repos/org/repo/pulls/7") return JSON.stringify({ stack: { number: 5 } });
      // Accepted, and then the poll itself is the call the limit answers.
      if (line.includes("merge-async") && !line.includes("merge-async/")) {
        return JSON.stringify({ status: "pending", details: { uuid: "u1" } });
      }
      if (line.includes("merge-async/u1")) {
        return { code: 1, stderr: "HTTP 403: API rate limit exceeded for 203.0.113.7." };
      }
      if (line === "gh api rate_limit") {
        return JSON.stringify({
          resources: { core: { reset: Math.floor((Date.now() + 20 * 60_000) / 1_000) } },
        });
      }
      return undefined;
    },
  });

  const either = await runEither(shell, mergePr(change(), repo, 7));
  expect(Result.isFailure(either)).toBe(true);
  {
    const failure = failureOf(either);
    {
      expect(failure._tag).toBe("BadRequestError");
      expect(failure.message).toMatch(
        /^could not confirm the merge of #7: GitHub rate limit reached; resets at \d\d:\d\d UTC \(in \d+ minutes\)$/,
      );
    }
  }
  // The pull request was never asked to confirm either: the same budget is shut.
  expect(shell.calls.map((c) => c.cmd.join(" "))).not.toContain("gh api repos/org/repo/pulls/7 -q .merged");
  forgetRateLimit();
});

test("mergePr: no worktree is a bad request before any merge is attempted", async () => {
  const repo = "/repos/merge-nowt";
  const either = await runEither(ghShell({ repo, noWorktree: true }), mergePr(change(), repo, 7));
  expect(Result.isFailure(either)).toBe(true);
  {
    const failure = failureOf(either);
    expect(failure._tag).toBe("BadRequestError");
  }
});

// --- Creating a pull request ------------------------------------------------------------------

test("createPr pushes and opens against the remote's default branch", async () => {
  const repo = "/repos/create-plain";
  const shell = ghShell({ repo });
  await runWithShell(shell, createPr(change(), repo));
  const lines = shell.calls.map((c) => c.cmd.join(" "));
  expect(lines).toContain("git push -u origin feature");
  // Nothing to say about the base: the change's branch starts from the default one.
  expect(lines).toContain("gh pr create --fill");
});

test("createPr targets the base branch and ties the new pull request into its stack", async () => {
  const repo = "/repos/create-stack";
  const shell = ghShell({
    repo,
    gh: (line) => {
      if (line.startsWith("gh repo view")) return "org/repo";
      if (line === "gh pr view --json number -q .number") return "42";
      if (line === "gh pr list --head PROJ-0 --state open --json number --limit 1") {
        return JSON.stringify([{ number: 7 }]);
      }
      if (line.startsWith("gh api repos/org/repo/pulls/7")) return JSON.stringify({ stack: { number: 5 } });
      return undefined;
    },
  });
  await runWithShell(
    shell,
    createPr(
      change({
        checkouts: [{ path: repo, location: "new", branch: { kind: "change" }, base: "origin/PROJ-0" }],
      }),
      repo,
    ),
  );
  const lines = shell.calls.map((c) => c.cmd.join(" "));
  // A change stacked on another branch must open against it, not against main.
  expect(lines).toContain("gh pr create --fill --base PROJ-0");
  // And the new pull request joins the stack the base branch already belongs to.
  expect(lines).toContain(
    "gh api -X POST -H X-GitHub-Api-Version: 2026-03-10 repos/org/repo/stacks/5/add -F pull_requests[]=42",
  );
});

test("createPr: no worktree and a failed push both stop before a pull request exists", async () => {
  const noWt = "/repos/create-nowt";
  const either = await runEither(ghShell({ repo: noWt, noWorktree: true }), createPr(change(), noWt));
  expect(Result.isFailure(either)).toBe(true);

  const repo = "/repos/create-nopush";
  const shell = ghShell({
    repo,
    gh: (line) => (line === "git push -u origin feature" ? { code: 1, stderr: "rejected" } : undefined),
  });
  const failed = await runEither(shell, createPr(change(), repo));
  expect(Result.isFailure(failed)).toBe(true);
  {
    const failure = failureOf(failed);
    expect(failure._tag).toBe("CliError");
  }
});

test("createPr forgets the change's cached pull-request reads", async () => {
  const repo = "/repos/create-invalidate";
  const own = "gh:pr:PROJ-1:";
  // `PROJ-10` is a strict prefix of `PROJ-1` only without the trailing colon; a prefix match
  // that forgot the colon would drop this change's reads too.
  const prefixSibling = "gh:pr:PROJ-10:";
  const unrelated = "gh:pr:OTHER:";
  // Populate every prefix the capability reads through (`CacheLive` wraps the installed runtime's cache).
  await runSwr(own, 60_000, async () => "cached");
  await runSwr(prefixSibling, 60_000, async () => "sibling");
  await runSwr(unrelated, 60_000, async () => "other");
  expect(runtimeCache().ageOf(own)).not.toBeUndefined();
  expect(runtimeCache().ageOf(prefixSibling)).not.toBeUndefined();
  expect(runtimeCache().ageOf(unrelated)).not.toBeUndefined();

  await runWithShell(ghShell({ repo }), createPr(change(), repo));

  // Opening the pull request made the cached answer wrong: it is forgotten. A change whose id
  // merely starts the same and an unrelated change both keep their cached reads.
  expect(runtimeCache().ageOf(own)).toBeUndefined();
  expect(runtimeCache().ageOf(prefixSibling)).not.toBeUndefined();
  expect(runtimeCache().ageOf(unrelated)).not.toBeUndefined();
});

// --- github-issues: pure parsing --------------------------------------------------------------

test("repoFromRemote reads the shapes a git remote comes in", () => {
  expect(repoFromRemote("https://github.com/owner/name.git")).toEqual({ owner: "owner", name: "name" });
  expect(repoFromRemote("git@github.com:owner/name.git")).toEqual({ owner: "owner", name: "name" });
  expect(repoFromRemote("ssh://git@github.com/owner/name.git")).toEqual({ owner: "owner", name: "name" });
  // Not GitHub, or nothing at all: no repository to name.
  expect(repoFromRemote("https://gitlab.com/owner/name.git")).toBeUndefined();
  // Only GitHub's own host: a look-alike that merely ends in it is not GitHub.
  expect(repoFromRemote("https://evilgithub.com/owner/name.git")).toBeUndefined();
  expect(repoFromRemote("git@evilgithub.com:owner/name.git")).toBeUndefined();
  expect(repoFromRemote("github.com/owner/name")).toEqual({ owner: "owner", name: "name" });
  expect(repoFromRemote("")).toBeUndefined();
});

// --- github-issues: reads through the Shell service -------------------------------------------

test("nameWithOwner reads the origin URL and caches the answer", async () => {
  // The execution count lives in the effect, not in `fakeShell.calls`: fakeShell records a call
  // when the work effect is built, and the cache only suppresses running it on the second ask.
  const runs: string[] = [];
  const shell: FakeShell = {
    calls: [],
    run: (cmd, opts) => {
      shell.calls.push({ cmd: [...cmd], cwd: opts?.cwd });
      return Effect.sync(() => {
        runs.push(cmd.join(" "));
        return { code: 0, stdout: "git@github.com:owner/name.git", stderr: "" };
      });
    },
  };
  expect(await runExtension(shell, nameWithOwner("/r/nwo-one"))).toBe("owner/name");
  expect(await runExtension(shell, nameWithOwner("/r/nwo-one"))).toBe("owner/name");
  // One subprocess for the dashboard's repeated asks about the same repository.
  expect(runs).toEqual(["git remote get-url origin"]);
});

test("nameWithOwner says nothing for a repository with no GitHub origin", async () => {
  const noRemote = fakeShell({ "git remote get-url origin": { code: 128, stderr: "no such remote" } });
  expect(await runExtension(noRemote, nameWithOwner("/r/nwo-two"))).toBeUndefined();

  const notGithub = fakeShell({ "git remote get-url origin": "https://gitlab.com/owner/name.git\n" });
  expect(await runExtension(notGithub, nameWithOwner("/r/nwo-three"))).toBeUndefined();
});

test("listIssues flattens gh's answer and names the repository", async () => {
  const shell = fakeShell({
    "git remote get-url origin": "https://github.com/owner/name.git\n",
    "gh issue list -R owner/name --state open --limit 100 --json number,title,state,url,assignees,labels":
      JSON.stringify([
        {
          number: 3,
          title: "Third",
          state: "OPEN",
          url: "u3",
          assignees: [{ login: "ada" }, { login: "" }],
          labels: [{ name: "bug" }, {}],
        },
        { number: 1, title: "First", state: "OPEN" },
      ]),
  });
  const listing = await runExtension(shell, listIssues("/r/list-one"));
  expect(listing.repository).toBe("owner/name");
  // Empty logins and unnamed labels are dropped rather than shown as blanks.
  expect(listing.issues).toEqual([
    { number: 3, title: "Third", state: "OPEN", url: "u3", assignees: ["ada"], labels: ["bug"] },
    { number: 1, title: "First", state: "OPEN", url: undefined, assignees: [], labels: [] },
  ]);
});

test("listIssues: a repository not on GitHub has none, and gh is never asked", async () => {
  const shell = fakeShell({ "git remote get-url origin": { code: 1, stderr: "nope" } });
  expect(await runExtension(shell, listIssues("/r/list-nogh"))).toEqual({ issues: [] });
  expect(shell.calls.some((c) => c.cmd[0] === "gh")).toBe(false);
});

test("listIssues: a failing or unreadable gh answer is no issues, not a failure", async () => {
  const failed = fakeShell({
    "git remote get-url origin": "https://github.com/owner/fail.git\n",
    "gh issue list -R owner/fail --state open --limit 100 --json number,title,state,url,assignees,labels": {
      code: 1,
      stderr: "boom",
    },
  });
  expect((await runExtension(failed, listIssues("/r/list-fail"))).issues).toEqual([]);

  const junk = fakeShell({
    "git remote get-url origin": "https://github.com/owner/junk.git\n",
    "gh issue list -R owner/junk --state open --limit 100 --json number,title,state,url,assignees,labels":
      "not json",
  });
  expect((await runExtension(junk, listIssues("/r/list-junk"))).issues).toEqual([]);
});

test("viewIssue flattens one issue and treats a missing or null answer as nothing", async () => {
  const shell = fakeShell({
    "gh issue view 5 -R owner/name --json number,title,state,url,assignees,labels": JSON.stringify({
      number: 5,
      title: "Five",
      state: "CLOSED",
      assignees: [{ login: "ada" }],
      labels: [{ name: "done" }],
    }),
  });
  expect(await runExtension(shell, viewIssue("owner/name", 5))).toEqual({
    number: 5,
    title: "Five",
    state: "CLOSED",
    url: undefined,
    assignees: ["ada"],
    labels: ["done"],
  });

  const missing = fakeShell({
    "gh issue view 9 -R owner/name --json number,title,state,url,assignees,labels": {
      code: 1,
      stderr: "not found",
    },
  });
  expect(await runExtension(missing, viewIssue("owner/name", 9))).toBeUndefined();

  const nulled = fakeShell({
    "gh issue view 9 -R owner/name --json number,title,state,url,assignees,labels": "null",
  });
  expect(await runExtension(nulled, viewIssue("owner/name", 9))).toBeUndefined();
});

// --- github-issues: creating and closing ------------------------------------------------------

test("createIssue returns the issue it just made, read back by number", async () => {
  const shell = fakeShell({
    "git remote get-url origin": "https://github.com/owner/name.git\n",
    "gh issue create -R owner/name -t New thing -b Some body": "https://github.com/owner/name/issues/5\n",
    "gh issue view 5 -R owner/name --json number,title,state,url,assignees,labels": JSON.stringify({
      number: 5,
      title: "New thing",
      state: "OPEN",
      assignees: [],
      labels: [],
    }),
  });
  expect(await runExtension(shell, createIssue("/r/create-body", "New thing", "Some body"))).toEqual({
    repository: "owner/name",
    issue: { number: 5, title: "New thing", state: "OPEN", url: undefined, assignees: [], labels: [] },
  });
});

test("createIssue omits a blank body and falls back when the new issue cannot be read back", async () => {
  const shell = fakeShell({
    "git remote get-url origin": "https://github.com/owner/name.git\n",
    "gh issue create -R owner/name -t Title": "https://github.com/owner/name/issues/6\n",
    "gh issue view 6 -R owner/name --json number,title,state,url,assignees,labels": {
      code: 1,
      stderr: "not yet",
    },
  });
  const created = await runExtension(shell, createIssue("/r/create-blank", "Title", "   "));
  // The read-back failed, so the fallback describes what was asked for and the URL gh printed,
  // rather than losing either.
  expect(created.issue).toEqual({
    number: 6,
    title: "Title",
    state: "open",
    url: "https://github.com/owner/name/issues/6",
    assignees: [],
    labels: [],
  });
  // Whitespace is not a body: no `-b` was passed.
  expect(shell.calls.some((c) => c.cmd.join(" ") === "gh issue create -R owner/name -t Title -b    ")).toBe(
    false,
  );
});

test("createIssue: a gated read-back still returns the issue it made", async () => {
  const shell = fakeShell({
    "git remote get-url origin": "https://github.com/owner/name.git\n",
    "gh issue create -R owner/name -t Title": "https://github.com/owner/name/issues/7\n",
    "gh api rate_limit": JSON.stringify({
      resources: { graphql: { reset: Math.floor((Date.now() + 30 * 60_000) / 1_000) } },
    }),
    "gh issue view 7 -R owner/name --json number,title,state,url,assignees,labels": {
      code: 1,
      stderr: "GraphQL: API rate limit already exceeded for user ID 13013300.",
    },
  });

  // The issue exists. A limit on reading it back must not turn the create into a failure the
  // caller retries — it would create a second issue.
  const created = await runExtension(shell, createIssue("/r/create-gated", "Title", undefined));
  // The URL gh printed is the one thing the read-back would have added: it still links.
  expect(created).toEqual({
    repository: "owner/name",
    issue: {
      number: 7,
      title: "Title",
      state: "open",
      url: "https://github.com/owner/name/issues/7",
      assignees: [],
      labels: [],
    },
  });
  forgetRateLimit();
});

test("createIssue: no GitHub remote, a failing gh and an unreadable URL are bad requests", async () => {
  const noRemote = fakeShell({ "git remote get-url origin": { code: 1, stderr: "none" } });
  const missing = await runExtensionEither(noRemote, createIssue("/r/create-nogh", "T", undefined));
  expect(Result.isFailure(missing) && missing.failure._tag).toBe("BadRequestError");

  const failed = fakeShell({
    "git remote get-url origin": "https://github.com/owner/name.git\n",
    "gh issue create -R owner/name -t T": { code: 1, stderr: "no permission" },
  });
  const refused = await runExtensionEither(failed, createIssue("/r/create-fail", "T", undefined));
  expect(Result.isFailure(refused) && refused.failure._tag).toBe("BadRequestError");
  {
    const failure = failureOf(refused);
    expect(failure.message).toContain("no permission");
  }

  const unreadable = fakeShell({
    "git remote get-url origin": "https://github.com/owner/name.git\n",
    "gh issue create -R owner/name -t T": "created but no url",
  });
  const noNumber = await runExtensionEither(unreadable, createIssue("/r/create-nonum", "T", undefined));
  expect(Result.isFailure(noNumber)).toBe(true);
  {
    const failure = failureOf(noNumber);
    expect(failure.message).toContain("could not read the new issue's number");
  }
});

test("completing a change closes its issue with a word about where the work landed", async () => {
  const shell = fakeShell({
    "git remote get-url origin": "https://github.com/owner/name.git\n",
    "gh issue close 7 -R owner/name -c Completed in change D": { code: 0, stdout: "" },
  });
  const c = change({ id: "D", extensions: { "github-issues": { repo: "/r/close", number: 7 } } });
  expect(await runExtension(shell, closeIssueOnComplete(c))).toBe("closed owner/name#7");
  expect(
    shell.calls.some(
      (call) => call.cmd.join(" ") === "gh issue close 7 -R owner/name -c Completed in change D",
    ),
  ).toBe(true);
});

test("completing a change without a GitHub remote says so, and a failing close is a bad request", async () => {
  const noRemote = fakeShell({ "git remote get-url origin": { code: 1, stderr: "none" } });
  const c1 = change({ id: "D", extensions: { "github-issues": { repo: "/r/close-nogh", number: 7 } } });
  expect(await runExtension(noRemote, closeIssueOnComplete(c1))).toBe(
    "not a GitHub repository: /r/close-nogh",
  );

  const failed = fakeShell({
    "git remote get-url origin": "https://github.com/owner/name.git\n",
    "gh issue close 7 -R owner/name -c Completed in change D": { code: 1, stderr: "refused" },
  });
  const c2 = change({ id: "D", extensions: { "github-issues": { repo: "/r/close-fail", number: 7 } } });
  const either = await runExtensionEither(failed, closeIssueOnComplete(c2));
  expect(Result.isFailure(either) && either.failure._tag).toBe("BadRequestError");
});

test("completing a change with no linked issue does nothing at all", async () => {
  const shell = fakeShell();
  expect(await runExtension(shell, closeIssueOnComplete(change()))).toBeUndefined();
  expect(shell.calls).toEqual([]);
});

test("the completion plan names the issue without asking gh", () => {
  expect(planIssueClose(withRef("/r/thing", 9))?.label).toBe("close thing#9");
  expect(planIssueClose(change())).toBeUndefined();
});

// --- github-issues: the card, titles and description ------------------------------------------

const cardStatus = githubIssues.cards![0]!.status!;

test("the card says 'none' for a change with no issue linked", async () => {
  expect(await runExtension(fakeShell(), cardStatus(change()))).toEqual({
    integration: "github-issues",
    title: "GitHub issues",
    state: "none",
    summary: "no issue linked",
    items: [],
  });
});

test("the card: a repository not on GitHub is an error, not a missing issue", async () => {
  const shell = fakeShell({ "git remote get-url origin": { code: 1, stderr: "no remote" } });
  const widget = await runExtension(shell, cardStatus(withRef("/r/card-nogh", 7)));
  expect(widget).toMatchObject({ state: "error", summary: "not a GitHub repository", items: [] });
});

test("the card: an issue that is not there is named as not found", async () => {
  const shell = fakeShell({
    "git remote get-url origin": "https://github.com/owner/name.git\n",
    "gh issue view 7 -R owner/name --json number,title,state,url,assignees,labels": {
      code: 1,
      stderr: "no issue",
    },
  });
  const widget = await runExtension(shell, cardStatus(withRef("/r/card-nf", 7)));
  expect(widget).toMatchObject({ state: "error", summary: "issue not found: #7", items: [] });
});

test("the card: one row for the issue, coloured and detailed by its state", async () => {
  const shell = fakeShell({
    "git remote get-url origin": "https://github.com/owner/name.git\n",
    "gh issue view 7 -R owner/name --json number,title,state,url,assignees,labels": JSON.stringify({
      number: 7,
      title: "Fix the thing",
      state: "closed",
      url: "https://github.com/owner/name/issues/7",
      assignees: [{ login: "ada" }],
      labels: [{ name: "bug" }],
    }),
  });
  const widget = await runExtension(shell, cardStatus(withRef("/r/card-ok", 7)));
  expect(widget.state).toBe("ok");
  expect(widget.summary).toBe("closed");
  expect(widget.items).toEqual([
    {
      label: "owner/name#7 Fix the thing",
      detail: "closed · ada · bug",
      url: "https://github.com/owner/name/issues/7",
      state: "ok",
    },
  ]);
});

test("the title source applies only to a change with a linked issue", () => {
  const applies = githubIssuesTitleSource.applies;
  expect(applies(withRef("/r/thing", 1))).toBe(true);
  expect(applies(change())).toBe(false);
});

test("the title source names only the changes with a readable linked issue", async () => {
  const shell = fakeShell({
    "git remote get-url origin": "https://github.com/owner/name.git\n",
    "gh issue view 7 -R owner/name --json number,title,state,url,assignees,labels": JSON.stringify({
      number: 7,
      title: "From the issue",
      state: "OPEN",
    }),
    "gh issue view 8 -R owner/name --json number,title,state,url,assignees,labels": {
      code: 1,
      stderr: "gone",
    },
  });
  const titles = await runExtension(
    shell,
    githubIssuesTitleSource.lookup([
      withRefId("A", "/r/titles", 7),
      withRefId("B", "/r/titles", 8),
      change({ id: "C" }),
    ]),
  );
  // B's lookup failed and C has no issue: the stored title stands for them.
  expect([...titles]).toEqual([["A", "From the issue"]]);
});

test("the description heading names the issue and its title when there is one", async () => {
  const shell = fakeShell({
    "git remote get-url origin": "https://github.com/owner/name.git\n",
    "gh issue view 7 -R owner/name --json number,title,state,url,assignees,labels": JSON.stringify({
      number: 7,
      title: "Fix the thing",
      state: "OPEN",
    }),
  });
  expect(await runExtension(shell, githubIssuesDescriptionSection.heading(withRef("/r/desc", 7)))).toBe(
    "owner/name#7 - Fix the thing",
  );
  // No issue linked: nothing to head a section with.
  expect(await runExtension(fakeShell(), githubIssuesDescriptionSection.heading(change()))).toBeUndefined();
});

test("the description heading keeps the reference when the issue or repository cannot be read", async () => {
  const unreadable = fakeShell({
    "git remote get-url origin": "https://github.com/owner/name.git\n",
    "gh issue view 7 -R owner/name --json number,title,state,url,assignees,labels": {
      code: 1,
      stderr: "gone",
    },
  });
  expect(await runExtension(unreadable, githubIssuesDescriptionSection.heading(withRef("/r/desc2", 7)))).toBe(
    "owner/name#7",
  );

  const notGithub = fakeShell({ "git remote get-url origin": { code: 1, stderr: "none" } });
  expect(
    await runExtension(notGithub, githubIssuesDescriptionSection.heading(withRef("/r/desc3", 7))),
  ).toBeUndefined();
});

// --- github-issues: the wizard routes ---------------------------------------------------------

const getIssues = githubIssues.routes!.find((r) => r.method === "GET")!;
const postIssues = githubIssues.routes!.find((r) => r.method === "POST")!;

test("the GET route lists a repository's issues", async () => {
  const shell = fakeShell({
    "git remote get-url origin": "https://github.com/owner/name.git\n",
    "gh issue list -R owner/name --state open --limit 100 --json number,title,state,url,assignees,labels":
      JSON.stringify([{ number: 1, title: "One", state: "OPEN" }]),
  });
  const res = await runExtension(shell, getIssues.handler(new Request("http://x/issues?repo=/r/route-get")));
  expect(await res.json()).toEqual({
    repository: "owner/name",
    issues: [{ number: 1, title: "One", state: "OPEN", url: undefined, assignees: [], labels: [] }],
  });
});

test("the POST route creates an issue and answers 201", async () => {
  const shell = fakeShell({
    "git remote get-url origin": "https://github.com/owner/name.git\n",
    "gh issue create -R owner/name -t New title -b Body": "https://github.com/owner/name/issues/11\n",
    "gh issue view 11 -R owner/name --json number,title,state,url,assignees,labels": JSON.stringify({
      number: 11,
      title: "New title",
      state: "OPEN",
    }),
  });
  const res = await runExtension(
    shell,
    postIssues.handler(
      new Request("http://x/issues", {
        method: "POST",
        body: JSON.stringify({ repo: "/r/route-post", title: " New title ", description: "Body" }),
      }),
    ),
  );
  expect(res.status).toBe(201);
  expect(await res.json()).toEqual({
    repository: "owner/name",
    issue: { number: 11, title: "New title", state: "OPEN", url: undefined, assignees: [], labels: [] },
  });
});

test("the POST route refuses a missing repository, a blank title and an unreadable body", async () => {
  const missing = await runExtensionEither(
    fakeShell(),
    postIssues.handler(
      new Request("http://x/issues", { method: "POST", body: JSON.stringify({ repo: "", title: "x" }) }),
    ),
  );
  expect(Result.isFailure(missing) && missing.failure._tag).toBe("BadRequestError");

  const blank = await runExtensionEither(
    fakeShell(),
    postIssues.handler(
      new Request("http://x/issues", {
        method: "POST",
        body: JSON.stringify({ repo: "/r/x", title: "   " }),
      }),
    ),
  );
  expect(Result.isFailure(blank) && blank.failure._tag).toBe("BadRequestError");

  // A body that is not JSON at all falls back to "no fields", which is the same bad request.
  const junk = await runExtensionEither(
    fakeShell(),
    postIssues.handler(new Request("http://x/issues", { method: "POST", body: "not json" })),
  );
  expect(Result.isFailure(junk) && junk.failure._tag).toBe("BadRequestError");
});

// --- github-issues: the link route ------------------------------------------------------------

const putLink = githubIssues.routes!.find((r) => r.method === "PUT")!;

/** The link route's effect, run as the dispatcher runs it: every capability provided, with the
 * extension's name bound to its `ExtensionStore`. */
const runLink = <A, E>(effect: Effect.Effect<A, E, Capabilities>): Promise<A> =>
  Effect.runPromise(Effect.provide(effect, capabilitiesLayer(workspaceById(undefined), "github-issues")));

/** The same, capturing a refusal instead of rejecting with it. */
const runLinkEither = <A, E>(effect: Effect.Effect<A, E, Capabilities>): Promise<Result.Result<A, E>> =>
  Effect.runPromise(
    Effect.result(Effect.provide(effect, capabilitiesLayer(workspaceById(undefined), "github-issues"))),
  );

test("the link route repoints a change, and refOf reads the new ref", async () => {
  await runLink(
    createChange({
      id: "PROJ-GH-LINK",
      checkouts: checkoutsOf(["/r/x"]),
      extensions: { "github-issues": { repo: "/r/x", number: 7 } },
    }),
  );

  const response = await runLink(
    putLink.handler(
      new Request("http://x/link", {
        method: "PUT",
        body: JSON.stringify({ repo: "/r/x", number: 8 }),
      }),
      { id: "PROJ-GH-LINK" },
    ),
  );
  expect(response.status).toBe(200);
  const updated = (await response.json()) as Change;
  expect(refOf(updated)).toEqual({ repo: "/r/x", number: 8 });

  // On disk, where the next read looks.
  expect(refOf((await runLink(readChange("PROJ-GH-LINK")))!)).toEqual({ repo: "/r/x", number: 8 });
});

test("the link route refuses a finished change: its completion already closed its issue", async () => {
  const created = await runLink(
    createChange({
      id: "PROJ-GH-LINK-DONE",
      checkouts: checkoutsOf(["/r/x"]),
      extensions: { "github-issues": { repo: "/r/x", number: 7 } },
    }),
  );
  await runLink(writeChange({ ...created, state: "Completed", completedAt: "2026-01-02T00:00:00.000Z" }));

  const either = await runLinkEither(
    putLink.handler(
      new Request("http://x/link", {
        method: "PUT",
        body: JSON.stringify({ repo: "/r/x", number: 8 }),
      }),
      { id: "PROJ-GH-LINK-DONE" },
    ),
  );
  {
    const failure = failureOf(either);
    {
      expect(failure._tag).toBe("BadRequestError");
    }
  }
  // The link stands as it was.
  expect(refOf((await runLink(readChange("PROJ-GH-LINK-DONE")))!)).toEqual({
    repo: "/r/x",
    number: 7,
  });
});

test("the link route 404s an unknown change and refuses a body without a ref", async () => {
  const missing = await runLinkEither(
    putLink.handler(
      new Request("http://x/link", {
        method: "PUT",
        body: JSON.stringify({ repo: "/r/x", number: 8 }),
      }),
      { id: "PROJ-GH-LINK-GONE" },
    ),
  );
  expect(Result.isFailure(missing) && missing.failure._tag).toBe("NotFoundError");

  await runLink(createChange({ id: "PROJ-GH-LINK-KEY", checkouts: checkoutsOf(["/r/x"]) }));
  for (const body of [{ number: 8 }, { repo: "  " }, { repo: "/r/x" }, { repo: "/r/x", number: "8" }]) {
    const blank = await runLinkEither(
      putLink.handler(new Request("http://x/link", { method: "PUT", body: JSON.stringify(body) }), {
        id: "PROJ-GH-LINK-KEY",
      }),
    );
    expect(Result.isFailure(blank) && blank.failure._tag).toBe("BadRequestError");
  }
});

test("mergeReadiness: content in main reads as merged without a PR", async () => {
  const check = async (
    name: string,
    opts: Omit<GhShellOptions, "repo">,
    expected: MergeReadiness,
  ): Promise<void> => {
    const repo = `/repos/${name}`;
    const shell = ghShell({ repo, ...opts });
    expect(await runWithShell(shell, mergeReadiness(change(), repo))).toEqual(expected);
  };

  // Contained outright: no PR, nothing beyond main.
  await check(
    "mr-integrated",
    { prs: [], gh: (line) => (line.startsWith("git rev-list --count") ? "0" : undefined) },
    { ready: true, merged: true },
  );
  // Squash-merged content: commits beyond main, but every one patch-identical upstream.
  await check(
    "mr-squashed",
    {
      prs: [],
      gh: (line) =>
        line.startsWith("git rev-list --count")
          ? "2"
          : line.startsWith("git cherry ")
            ? "- abc123 first\n- def456 second"
            : undefined,
    },
    { ready: true, merged: true },
  );
  // Genuinely unmerged: one commit with no upstream twin.
  await check(
    "mr-diverged",
    {
      prs: [],
      gh: (line) =>
        line.startsWith("git rev-list --count")
          ? "2"
          : line.startsWith("git cherry ")
            ? "- abc123 first\n+ def456 second"
            : undefined,
    },
    { ready: false, reason: "mr-diverged: no pull request", kind: "forceable" },
  );
  // A closed PR whose content landed elsewhere reads as merged too.
  await check(
    "mr-closed-landed",
    {
      prs: [pr({ state: "CLOSED" })],
      gh: (line) => (line.startsWith("git rev-list --count") ? "0" : undefined),
    },
    { ready: true, merged: true },
  );
  // An open PR asserts "under review" and still gates, even on an integrated branch.
  await check(
    "mr-open-integrated",
    {
      prs: [pr({ reviewDecision: "REVIEW_REQUIRED" })],
      gh: (line) => (line.startsWith("git rev-list --count") ? "0" : undefined),
    },
    { ready: false, reason: "mr-open-integrated: not approved (review required)", kind: "forceable" },
  );
});
