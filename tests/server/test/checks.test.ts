/** Waiting for the checks of a change's pull requests, over a `gh` that answers what the test says. */
import { beforeAll, expect, test } from "bun:test";
import { join } from "node:path";
import { waitFor } from "@corvi/test-support/wait";
import { corviIn, type Ran } from "../src/cli.ts";
import { scripted } from "../src/programs.ts";
import { git, repositoryWithRemote } from "../src/repositories.ts";
import { suite } from "../src/suite.ts";

const corvi = suite("suite-checks", {
  config: {
    extensions: ["github"],
    workspaces: [
      { id: "main", name: "Main" },
      { id: "plain", name: "Plain", settings: { extensions: [] } },
    ],
  },
  // Two seconds between two looks, and all that is waited for goes as much quicker: 4 for the other workflows of a push, 8 for a
  // GitHub that fails, 16 for a commit without checks.
  env: { CORVI_CHECKS_PACE_MS: "2000" },
  before: async (root) => {
    await scripted(() => root, "gh").answers("auth", {});
  },
});
const { api } = corvi;
const gh = scripted(() => corvi.root(), "gh");
const run = corviIn(() => corvi.root());

const ahead = (ms: number): string => new Date(Date.now() + ms).toISOString();
const LONG_AGO = "2026-01-01T00:00:00Z";
type Job = {
  readonly id: number;
  readonly name: string;
  readonly status: string;
  readonly conclusion: string | null;
  readonly runner_name?: string;
  readonly steps?: readonly object[];
};
const job = (id: number, name: string, conclusion: string | null, more: Partial<Job> = {}): Job => ({
  id,
  name,
  status: conclusion === null ? "in_progress" : "completed",
  conclusion,
  runner_name: "one",
  steps: [{ name: "run", conclusion }],
  ...more,
});
type Pull = { readonly number: number; readonly url: string; readonly head: string };

let shop = "";
let bakery = "";
let number = 40;

/** GitHub says this of a pull request from now on. */
const view = (pull: Pull, more: object = {}): Promise<void> =>
  gh.answers(`pr view ${pull.url} `, {
    out: {
      state: "OPEN",
      headRefOid: pull.head,
      mergeable: "MERGEABLE",
      statusCheckRollup: [],
      ...more,
    },
  });
/** The one run of its commit: how it ended, or null while it goes on, and its jobs. */
const ran = async (
  pull: Pull,
  conclusion: string | null,
  jobs: readonly Job[] = [],
  attempt = 1,
  created = LONG_AGO,
): Promise<void> => {
  const of = `api --hostname github.com repos/acme/shop/actions/runs`;
  await gh.answers(`${of}/${pull.number}/attempts/${attempt}/jobs`, { out: { jobs } });
  await gh.answers(`${of}?head_sha=${pull.head}`, {
    out: {
      workflow_runs: [
        {
          id: pull.number,
          run_attempt: attempt,
          workflow_id: 1,
          name: "CI",
          event: "pull_request",
          status: conclusion === null ? "in_progress" : "completed",
          conclusion,
          html_url: `https://github.com/acme/shop/actions/runs/${pull.number}`,
          created_at: created,
        },
      ],
    },
  });
};
const makeChange = async (id: string, repositories: readonly string[], workspace = "main"): Promise<void> => {
  const checkouts = repositories.map((path) => ({ path, location: "new", branch: { kind: "change" } }));
  expect((await api.post("/api/changes", { id, workspace, checkouts })).status).toBe(201);
};
/** A change with a pull request of its own. */
const opened = async (id: string): Promise<Pull> => {
  number += 1;
  const url = `https://github.com/acme/shop/pull/${number}`;
  const pull = { number, url, head: String(number).repeat(20) };
  await gh.answers(`pr list --head ${id} `, { out: [{ number, title: id, url, state: "OPEN" }] });
  await view(pull);
  await makeChange(id, [shop]);
  return pull;
};
const awaited = (id: string, ...args: readonly string[]): Promise<Ran> =>
  run(["checks", "await", "--change", id, ...args]);
const asked = async (start: string): Promise<number> =>
  (await gh.calls()).filter((call) => call.startsWith(start)).length;

beforeAll(async () => {
  shop = await repositoryWithRemote(corvi.root(), "shop");
  bakery = await repositoryWithRemote(corvi.root(), "bakery");
});

test("checks that are all green have passed, and only then", async () => {
  const pull = await opened("CK-1");
  await ran(pull, null, [job(1, "lint", "success"), job(2, "test", null)]);
  const waiting = await awaited("CK-1", "--wait-seconds", "0");
  expect(waiting.code).toBe(6);
  expect(waiting.out).toContain(`shop #${pull.number}: running`);
  expect(waiting.out).toContain("still going on: test (in progress)");

  const wait = awaited("CK-1", "--wait-seconds", "40");
  const before = await asked(`pr view ${pull.url}`);
  await waitFor("a look", async () => (await asked(`pr view ${pull.url}`)) > before);
  await ran(pull, "success");
  const passed = await wait;
  expect([passed.code, passed.err]).toEqual([0, ""]);
  expect(passed.out).toContain("passed: every check is green");
  const { body } = await api.get("/api/changes/CK-1/checks/await?wait=0");
  expect(body).toMatchObject({
    status: "passed",
    pulls: [{ repository: "shop", pull: pull.number, state: "passed", commit: pull.head, passed: ["CI"] }],
  });
}, 60_000);

test("a job that failed ends the wait, and with --all only once the others have ended", async () => {
  const pull = await opened("CK-2");
  const failing = job(3, "test", null, {
    steps: [
      { name: "build", conclusion: "success" },
      { name: "run the tests", conclusion: "failure" },
    ],
  });
  await ran(pull, null, [failing, job(4, "mac", null)]);
  const failed = await awaited("CK-2");
  expect(failed.code).toBe(5);
  expect(failed.out).toContain("FAILED  test (step failed: run the tests)");
  expect(failed.out).toContain("repos/acme/shop/actions/jobs/3/logs");
  expect(failed.out).toContain("still going on: mac (in progress)");
  const all = await awaited("CK-2", "--all", "--wait-seconds", "0");
  expect(all.code).toBe(6);
  await ran(pull, "failure", [job(3, "test", "failure"), job(4, "mac", "success")]);
  expect((await awaited("CK-2", "--all")).code).toBe(5);

  // Run again: what was known of the attempt before it does not count any more.
  await ran(pull, null, [job(5, "test", null)], 2);
  const again = await awaited("CK-2", "--wait-seconds", "0");
  expect([again.code, again.out.includes("FAILED")]).toEqual([6, false]);
}, 60_000);

test("a job that never got a runner is no failure, and is said with how to run it again", async () => {
  const pull = await opened("CK-3");
  await ran(pull, "failure", [
    job(6, "test", "success"),
    job(7, "mac", "cancelled", { steps: [], runner_name: "" }),
  ]);
  const told = await awaited("CK-3");
  expect(told.code).toBe(5);
  expect(told.out).toContain("NEVER STARTED  mac");
  expect(told.out).toContain("gh run rerun --job 7 -R github.com/acme/shop");
  expect(told.out).not.toContain("FAILED");
});

test("a list of jobs that is late is asked for again", async () => {
  const pull = await opened("CK-13");
  // Without any job at first.
  await ran(pull, "failure");
  expect((await awaited("CK-13")).out).toContain("FAILED  CI (failure)");
  await ran(pull, "failure", [
    job(10, "test", "success"),
    job(11, "mac", null, { steps: [], runner_name: "" }),
  ]);
  expect((await awaited("CK-13")).out).toContain("FAILED  CI (failure)");
  await ran(pull, "failure", [
    job(10, "test", "success"),
    job(11, "mac", "cancelled", { steps: [], runner_name: "" }),
  ]);
  const told = (await awaited("CK-13")).out;
  expect([told.includes("NEVER STARTED  mac"), told.includes("FAILED")]).toEqual([true, false]);
});

test("a run from before the pull request was opened is not all that will come", async () => {
  const pull = await opened("CK-16");
  await ran(pull, "skipped");
  await view(pull, { createdAt: ahead(4_000) });
  expect((await api.get("/api/changes/CK-16/checks/await?wait=0")).body.status).toBe("timeout");
  const told = (await api.get("/api/changes/CK-16/checks/await?wait=40")).body;
  // What was skipped is green, and says that it did not run.
  expect(told).toMatchObject({ status: "passed", pulls: [{ passed: ["CI (skipped)"] }] });
}, 60_000);

test("GitHub gets some time to find out whether a pull request merges, and that is said", async () => {
  const pull = await opened("CK-17");
  await ran(pull, "success");
  await view(pull, { mergeable: "UNKNOWN" });
  const first = (await api.get("/api/changes/CK-17/checks/await?wait=0")).body;
  expect(first).toMatchObject({ status: "timeout", pulls: [{ state: "running" }] });
  expect(first.pulls[0].problem).toContain("still finds out whether it merges");
  const told = (await api.get("/api/changes/CK-17/checks/await?wait=40")).body;
  expect(told).toMatchObject({ status: "passed", pulls: [{ state: "passed" }] });
  expect(told.pulls[0].problem).toContain("does not say whether it merges");
}, 60_000);

test("a look at a fresh push does not become passed while GitHub fails", async () => {
  const pull = await opened("CK-14");
  await ran(pull, "success", [], 1, ahead(4_000));
  const wait = awaited("CK-14", "--wait-seconds", "60");
  await waitFor(
    "a look",
    async () =>
      (await asked(`api --hostname github.com repos/acme/shop/actions/runs?head_sha=${pull.head}`)) > 0,
  );
  await gh.answers(`pr view ${pull.url} `, { err: "gh: could not resolve host", code: 1 });
  const told = await wait;
  expect(told.code).toBe(5);
  expect(told.out).toContain("unknown (gh: could not resolve host)");
}, 90_000);

test("a commit for which nothing begins has no checks, and a merged pull request waits for none", async () => {
  const pull = await opened("CK-15");
  await gh.answers(`api --hostname github.com repos/acme/shop/actions/runs?head_sha=${pull.head}`, {
    out: { workflow_runs: [] },
  });
  expect((await api.get("/api/changes/CK-15/checks/await?wait=0")).body.status).toBe("timeout");
  const told = await awaited("CK-15", "--wait-seconds", "60");
  expect([told.code, told.out.includes("no check began")]).toEqual([5, true]);
  await view(pull, { state: "MERGED" });
  const merged = (await api.get("/api/changes/CK-15/checks/await")).body;
  expect(merged).toMatchObject({ status: "none", pulls: [{ state: "merged" }] });
}, 90_000);

test("a pull request that conflicts has not passed, though a scanner did", async () => {
  const pull = await opened("CK-4");
  await ran(pull, "success");
  await view(pull, { mergeable: "CONFLICTING" });
  const told = await awaited("CK-4");
  expect(told.code).toBe(5);
  expect(told.out).toContain("it conflicts with its base");
});

test("the checks of other apps count too", async () => {
  const pull = await opened("CK-5");
  await ran(pull, "success");
  const context = { context: "jenkins", state: "PENDING", targetUrl: "https://ci.example.com/1" };
  await view(pull, { statusCheckRollup: [context] });
  expect((await awaited("CK-5", "--wait-seconds", "0")).out).toContain("still going on: jenkins (pending)");
  await view(pull, { statusCheckRollup: [{ ...context, state: "FAILURE" }] });
  const told = await awaited("CK-5");
  expect(told.out).toContain("FAILED  jenkins (failure)\n    https://ci.example.com/1");
});

test("many who wait cost one look", async () => {
  const pull = await opened("CK-6");
  await ran(pull, null, [job(8, "test", null)]);
  const before = await asked(`pr view ${pull.url}`);
  const waits = [1, 2, 3, 4].map(() => api.get("/api/changes/CK-6/checks/await?wait=7"));
  for (const { body } of await Promise.all(waits)) expect(body.status).toBe("timeout");
  // A first look each at most, and then one every two seconds for all of them.
  expect((await asked(`pr view ${pull.url}`)) - before).toBeLessThanOrEqual(10);
  // One that fails is no reason to ask more.
  await gh.answers(`pr view ${pull.url} `, { err: "gh: could not resolve host", code: 1 });
  const failing = await asked(`pr view ${pull.url}`);
  await Promise.all([1, 2, 3, 4].map(() => api.get("/api/changes/CK-6/checks/await?wait=7")));
  expect((await asked(`pr view ${pull.url}`)) - failing).toBeLessThanOrEqual(10);
}, 45_000);

test("a commit that is pushed during the wait is the one that counts", async () => {
  const pull = await opened("CK-7");
  await ran(pull, null, [job(9, "test", null)]);
  const wait = api.get("/api/changes/CK-7/checks/await?wait=40");
  await waitFor("a look", async () => (await asked(`pr view ${pull.url}`)) > 0);
  const next = { ...pull, number: 900, head: "f".repeat(40) };
  await ran(next, "success");
  await view(next);
  expect((await wait).body).toMatchObject({ status: "passed", pulls: [{ commit: next.head }] });
}, 60_000);

test("what GitHub does not show of the last push is waited for, and what is not pushed is said", async () => {
  const pull = await opened("CK-8");
  await ran(pull, "success");
  const worktree = join(corvi.root(), "changes", "CK-8", "shop");
  const commit = async (text: string): Promise<string> => {
    await Bun.write(join(worktree, "work.txt"), text);
    await git(worktree, "add", ".");
    await git(worktree, "commit", "--quiet", "-m", text);
    return git(worktree, "rev-parse", "HEAD");
  };
  const first = await commit("one");
  await view({ ...pull, head: first });
  await ran({ ...pull, head: first }, "success");
  await commit("two");
  await git(worktree, "push", "--quiet", "-u", "origin", "CK-8");
  const behind = (await api.get("/api/changes/CK-8/checks/await?wait=0")).body;
  expect(behind).toMatchObject({ status: "timeout", pulls: [{ state: "running", commit: first }] });
  expect(behind.pulls[0].problem).toContain("does not show the commit");

  const pushed = await git(worktree, "rev-parse", "HEAD");
  await view({ ...pull, head: pushed });
  await ran({ ...pull, head: pushed }, "success");
  await commit("three");
  const told = (await api.get("/api/changes/CK-8/checks/await?wait=0")).body;
  expect(told).toMatchObject({ status: "passed", pulls: [{ state: "passed", unpushed: 1 }] });

  // A push that replaces commits is no different, and what somebody else pushed is not behind.
  await git(worktree, "commit", "--quiet", "--amend", "-m", "other");
  await git(worktree, "reset", "--quiet", "--soft", "HEAD~2");
  await git(worktree, "commit", "--quiet", "-m", "both");
  await git(worktree, "push", "--quiet", "--force", "origin", "CK-8");
  const replaced = (await api.get("/api/changes/CK-8/checks/await?wait=0")).body;
  expect(replaced).toMatchObject({ status: "timeout", pulls: [{ state: "running", commit: pushed }] });
  await view(pull);
  expect((await api.get("/api/changes/CK-8/checks/await?wait=0")).body.status).toBe("passed");
});

test("a GitHub that cannot be asked is not known, and has not passed", async () => {
  const pull = await opened("CK-9");
  await gh.answers(`pr view ${pull.url} `, { err: "gh: could not resolve host", code: 1 });
  const told = await awaited("CK-9", "--wait-seconds", "0");
  expect(told.code).toBe(6);
  expect(told.out).toContain("unknown (gh: could not resolve host)");
  // An answer without the runs says nothing of them either.
  await view(pull);
  await gh.answers(`api --hostname github.com repos/acme/shop/actions/runs?head_sha=${pull.head}`, {
    out: { message: "try later" },
  });
  const odd = (await api.get("/api/changes/CK-9/checks/await?wait=0")).body;
  expect(odd).toMatchObject({ status: "timeout", pulls: [{ state: "unknown" }] });
});

test("a repository without a pull request does not hold up the others", async () => {
  const pull = await opened("CK-10");
  await ran(pull, "success");
  await gh.answers("pr list --head CK-11 ", { out: [] });
  await makeChange("CK-11", [shop, bakery]);
  const none = await awaited("CK-11");
  expect([none.code, none.out.includes("no pull request to wait for")]).toEqual([5, true]);
  const unknown = await awaited("CK-11", "--repository", "garage");
  expect([unknown.code, unknown.err.includes("no repository garage")]).toEqual([4, true]);
  const one = await api.get("/api/changes/CK-11/checks/await?repository=bakery");
  expect(one.body.pulls.map((it: { repository: string }) => it.repository)).toEqual(["bakery"]);
  await makeChange("CK-12", [shop], "plain");
  expect((await api.get("/api/changes/CK-12/checks/await")).status).toBe(409);
});
