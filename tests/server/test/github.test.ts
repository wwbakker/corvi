/** Pull requests and issues of GitHub, through a `gh` that answers what the test says, and completing a
 * change, which merges them. */
import { beforeAll, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Answer } from "../src/api.ts";
import { scripted } from "../src/programs.ts";
import { git, remoteOf, repositoryWithRemote } from "../src/repositories.ts";
import { suite } from "../src/suite.ts";

const corvi = suite("suite-github", {
  config: { extensions: ["github", "github-issues"] },
  before: async (root) => {
    await scripted(() => root, "gh").answers("auth", {});
  },
});
const { api } = corvi;
const gh = scripted(() => corvi.root(), "gh");

const PR = {
  number: 7,
  title: "Add the thing",
  url: "https://github.com/acme/shop/pull/7",
  state: "OPEN",
  isDraft: false,
  reviewDecision: "APPROVED",
  mergeable: "MERGEABLE",
  statusCheckRollup: [{ conclusion: "SUCCESS" }],
};
const makeChange = async (id: string, repository: string): Promise<Answer> => {
  const made = await api.post("/api/changes", {
    id,
    checkouts: [{ path: repository, location: "new", branch: { kind: "change" } }],
  });
  expect(made.status).toBe(201);
  return made;
};
const commitIn = async (worktree: string): Promise<void> => {
  await Bun.write(join(worktree, "work.txt"), "work\n");
  await git(worktree, "add", ".");
  await git(worktree, "commit", "--quiet", "-m", "work");
};
const cardText = async (path: string): Promise<string> => (await api.get(path)).text;

let shop = "";
beforeAll(async () => {
  shop = await repositoryWithRemote(corvi.root(), "shop");
  await gh.answers("api graphql", {
    out: { data: { viewer: { login: "me" }, repository: { pullRequest: { reviewThreads: { nodes: [] } } } } },
  });
  await gh.answers("api repos/acme/shop/pulls/7", { out: { stack: null, merged: true } });
  await gh.answers("repo view", { out: "acme/shop" });
  await gh.answers("pr checks", { out: [] });
  await gh.answers("pr merge", {});
});

test("the cards of a change are those of its workspace's extensions, a repository at a time", async () => {
  await gh.answers("pr list", { out: [PR] });
  await makeChange("GH-1", shop);
  const cards = (await api.get("/api/changes/GH-1/cards")).body;
  const names = cards.map((card: { name: string }) => card.name);
  expect(names).toContain("github");
  expect(names).not.toContain("jira");
  expect(cards.find((card: { name: string }) => card.name === "github").perRepo).toBe(true);
  const items = `/api/changes/GH-1/cards/github/items?path=${encodeURIComponent(shop)}`;
  expect(await cardText(items)).toContain(PR.url);
  expect((await api.get("/api/changes/GH-1/cards/github/items")).status).toBe(400);
  expect((await api.get("/api/changes/GH-1/cards/nothing")).status).toBe(404);
  expect((await api.get("/api/changes/GH-1/cards/github-issues")).status).toBe(200);
  expect((await api.get("/api/changes/GH-1/widgets")).body.widgets).toBeArray();
  expect((await api.get("/api/pages")).body.pages).toBeArray();
  expect((await api.get("/api/wizard")).body.steps).toBeArray();
  // Read once for all who show it.
  const asked = async (): Promise<number> =>
    (await gh.calls()).filter((call) => call.startsWith("pr list --head GH-1")).length;
  const before = await asked();
  await cardText(items);
  await api.get("/api/changes/GH-1/summary");
  expect(await asked()).toBe(before);
});

test("a gh that fails is told on the card, and the rest of the change still answers", async () => {
  const other = await repositoryWithRemote(corvi.root(), "failing");
  await gh.answers("pr list --head GH-FAIL", { err: "gh: could not resolve host", code: 1 });
  await makeChange("GH-FAIL", other);
  const items = `/api/changes/GH-FAIL/cards/github/items?path=${encodeURIComponent(other)}`;
  expect(await cardText(items)).toContain("could not resolve host");
  expect((await api.get("/api/changes/GH-FAIL/summary")).status).toBe(200);
  const completion = (await api.get("/api/changes/GH-FAIL/completion")).body;
  expect(completion.ready).toBe(false);
  expect(completion.reasons.join()).toContain("could not resolve host");
});

test("a branch that has no pull request yet gets one from the card's action", async () => {
  await gh.answers("pr list --head GH-2", { out: [] });
  await gh.answers("pr create", { out: "https://github.com/acme/shop/pull/8" });
  await makeChange("GH-2", shop);
  await commitIn(join(corvi.root(), "changes", "GH-2", "shop"));
  expect((await api.post("/api/changes/GH-2/cards/github/actions/create", { arg: shop })).status).toBe(200);
  // Pushed, and asked for with what the commits say.
  expect(await git(remoteOf(corvi.root(), "shop"), "log", "-1", "--format=%s", "GH-2")).toBe("work");
  expect(await gh.calls()).toContain("pr create --fill");
  expect((await api.post("/api/changes/GH-2/cards/github/actions/nothing", { arg: shop })).status).toBe(400);
});

test("a change that is not ready says why, and nothing is merged", async () => {
  await gh.answers("pr list --head GH-3", { out: [{ ...PR, reviewDecision: "REVIEW_REQUIRED" }] });
  await makeChange("GH-3", shop);
  await commitIn(join(corvi.root(), "changes", "GH-3", "shop"));
  const refused = await api.post("/api/changes/GH-3/complete", {});
  expect(refused.status).toBe(409);
  const kinds = refused.body.reasons.map((reason: { kind: string }) => reason.kind);
  expect(kinds.length).toBeGreaterThan(0);
  expect(kinds).not.toContain("hard");
  // What was never committed is nowhere else, so no force takes it.
  await Bun.write(join(corvi.root(), "changes", "GH-3", "shop", "work.txt"), "changed\n");
  expect((await api.post("/api/changes/GH-3/complete", { force: true })).status).toBe(400);
  expect((await gh.calls()).filter((call) => call.startsWith("pr merge"))).toEqual([]);
  expect((await api.get("/api/changes/GH-3")).body.completedAt).toBeUndefined();
});

test("completing merges the pull request, closes the issue, and puts the change away", async () => {
  await gh.answers("pr list --head GH-4", { out: [PR] });
  await gh.answers("issue close", {});
  await makeChange("GH-4", shop);
  const worktree = join(corvi.root(), "changes", "GH-4", "shop");
  await commitIn(worktree);
  await git(worktree, "push", "--quiet", "-u", "origin", "GH-4");
  const link = await api.put("/api/ext/github-issues/changes/GH-4/link", { repo: shop, number: 3 });
  expect(link.status).toBe(200);

  expect((await api.get("/api/changes/GH-4/completion")).body).toMatchObject({
    ready: true,
    toMerge: [{ repo: shop, number: 7 }],
  });
  const completed = await api.post("/api/changes/GH-4/complete", {});
  expect(completed.status).toBe(200);
  expect(completed.body.change.state).toBe("Completed");
  const calls = await gh.calls();
  expect(calls).toContain("pr merge 7 --squash");
  expect(calls.some((call) => call.startsWith("issue close 3 -R acme/shop"))).toBe(true);
  expect(existsSync(worktree)).toBe(false);
  const progress = (await api.get("/api/changes/GH-4/completion/progress")).body;
  expect(progress.finishedAt).toBeString();
  expect(progress.steps.every((step: { state: string }) => step.state === "done")).toBe(true);
  expect(await corvi.json("changes-archive", "GH-4", "change.json")).toMatchObject({ state: "Completed" });
  // Over is over: it is not completed again, not acted on, and does not come back.
  expect((await api.post("/api/changes/GH-4/reopen")).status).toBeOneOf([400, 409]);
  expect((await api.post("/api/changes/GH-4/cards/github/actions/create", { arg: shop })).status).toBe(409);
});

test("a merge that GitHub refuses stops there, and says where", async () => {
  await gh.answers("pr list --head GH-5", {
    out: [{ ...PR, number: 9, url: "https://github.com/acme/shop/pull/9" }],
  });
  await gh.answers("api repos/acme/shop/pulls/9", { out: { stack: null, merged: false } });
  await gh.answers("pr merge 9", { err: "the base branch was modified", code: 1 });
  await makeChange("GH-5", shop);
  const worktree = join(corvi.root(), "changes", "GH-5", "shop");
  await commitIn(worktree);
  await git(worktree, "push", "--quiet", "-u", "origin", "GH-5");
  const failed = await api.post("/api/changes/GH-5/complete", {});
  expect(failed.status).toBeGreaterThanOrEqual(400);
  expect(failed.body.error).toContain("the base branch was modified");
  expect(existsSync(worktree)).toBe(true);
  expect((await api.get("/api/changes/GH-5")).body.completedAt).toBeUndefined();
  const progress = (await api.get("/api/changes/GH-5/completion/progress")).body;
  expect(progress.error).toContain("the base branch was modified");

  // One of a stack is merged in another way: nothing is merged when nobody can say whether it is one.
  const before = (await gh.calls()).filter((call) => call.startsWith("pr merge 9")).length;
  await gh.answers("api repos/acme/shop/pulls/9", { err: "GitHub is away", code: 1 });
  const unknown = await api.post("/api/changes/GH-5/complete", {});
  expect(unknown.body.error).toContain("GitHub is away");
  expect((await gh.calls()).filter((call) => call.startsWith("pr merge 9"))).toHaveLength(before);
});

test("issues are listed and made for the wizard, and a change is called after its issue", async () => {
  const issue = {
    number: 3,
    title: "It breaks",
    state: "OPEN",
    url: "https://github.com/acme/shop/issues/3",
    assignees: [],
    labels: [],
  };
  await gh.answers("issue list -R acme/shop", { out: [issue] });
  await gh.answers("issue view 3", { out: issue });
  await gh.answers("issue create -R acme/shop -t New", { out: "https://github.com/acme/shop/issues/3" });
  const path = `/api/ext/github-issues/issues?repo=${encodeURIComponent(shop)}`;
  expect((await api.get(path)).body.issues[0]).toMatchObject({ number: 3, title: "It breaks" });
  const made = await api.post("/api/ext/github-issues/issues", { repo: shop, title: "New" });
  expect(made.status).toBe(201);
  expect((await api.post("/api/ext/github-issues/issues", { repo: shop, title: " " })).status).toBe(400);
  await api.post("/api/changes", { id: "GH-6", state: "Ideation" });
  await api.put("/api/ext/github-issues/changes/GH-6/link", { repo: shop, number: 3 });
  await api.get("/api/titles");
  expect((await api.get("/api/changes/GH-6")).body.title).toBe("It breaks");
  expect((await api.get("/api/changes/GH-6/description")).body.text).toContain("It breaks");
  expect((await api.get("/api/ext/nothing/at-all")).status).toBe(404);
});
