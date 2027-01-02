/** Work that is merged into a branch of the repository on this computer, without a pull request. */
import { beforeAll, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import type { Answer } from "../src/api.ts";
import { changeWith, commit, identity, inPlace, put, worktree } from "../src/checkouts.ts";
import { standIn } from "../src/programs.ts";
import { git, repository, repositoryWithRemote } from "../src/repositories.ts";
import { suite } from "../src/suite.ts";

/** A `gh` that notes the repository of every call, and refuses one without a remote as the real one does. Each other has the
 * pull request in `gh/<repository>.json`. */
const github = (root: string): Promise<void> =>
  standIn(
    root,
    "gh",
    `name=$(basename "$PWD"); pr='${root}/gh/'"$name"; echo "$name $*" >> '${root}/gh.calls'
[ -n "$(git remote)" ] || { echo "no git remotes found" >&2; exit 1; }
case "$*" in
  "pr list "*) cat "$pr.json" 2>/dev/null || echo '[]' ;;
  "pr merge "*) [ ! -e "$pr.refused" ] || { echo "not now" >&2; exit 1; }; sed 's/"OPEN"/"MERGED"/' "$pr.json" > "$pr.new" && mv "$pr.new" "$pr.json" ;;
  "repo view "*) echo "acme/$name" ;;
  "api repos/"*) echo '{"stack":null}' ;;
esac`,
  );

const corvi = suite("suite-local-merge", {
  config: { extensions: ["git", "github"] },
  env: identity,
  before: github,
});
const { api } = corvi;

let shop = "";
let site = "";
beforeAll(async () => {
  shop = await repositoryWithRemote(corvi.root(), "shop");
  site = await repositoryWithRemote(corvi.root(), "site");
});

const local = { merge: "local" };
const inChange = (id: string, ...path: string[]): string => join(corvi.root(), "changes", id, ...path);
const complete = (id: string, body: object = {}): Promise<Answer> =>
  api.post(`/api/changes/${id}/complete`, body);
const subjects = async (folder: string, name = "main"): Promise<string[]> =>
  (await git(folder, "log", "--format=%s", name)).split("\n");
const branches = (source: string): Promise<string> => git(source, "branch", "--format=%(refname:short)");
const calls = (): Promise<string> => readFile(join(corvi.root(), "gh.calls"), "utf8").catch(() => "");
const row = async (id: string, card: string, source: string): Promise<any> =>
  (await api.get(`/api/changes/${id}/cards/${card}/items?path=${encodeURIComponent(source)}`)).body.items[0];

for (const kind of ["worktree", "clone"])
  test(`completing merges the work of a ${kind} into main here as one commit, and asks GitHub nothing`, async () => {
    const id = `LM-${kind}`;
    const source = await repositoryWithRemote(corvi.root(), `own-${kind}`);
    await changeWith(api, id, worktree(source, { ...local, kind }));
    const folder = inChange(id, `own-${kind}`);
    await commit(folder, { "one.txt": "1\n" }, "first");
    await commit(folder, { "two.txt": "2\n" }, "second");
    // The user's own work in the repository stays as it is.
    await put(source, { "README.md": "not committed\n" });
    const { body: asked } = await api.get(`/api/changes/${id}/completion`);
    expect(asked).toMatchObject({ ready: true, reasons: [], toMerge: [{ repo: source, into: "main" }] });

    const done = await complete(id);
    expect(done.status).toBe(200);
    expect(await subjects(source)).toEqual([id, "init"]);
    expect(await git(source, "log", "-1", "--format=%b")).toBe("* first\n* second");
    expect(await readFile(join(source, "two.txt"), "utf8")).toBe("2\n");
    expect(await readFile(join(source, "README.md"), "utf8")).toBe("not committed\n");
    expect(await branches(source)).toBe("main");
    expect(existsSync(folder)).toBe(false);
    // Nothing was pushed.
    expect(await git(source, "rev-list", "--count", "origin/main..main")).toBe("1");
    expect(await calls()).not.toContain(`own-${kind} `);
  });

test("a repository without a remote lands here without being told to, and the next change has that work", async () => {
  const alone = await repository(corvi.root(), "alone");
  await changeWith(api, "LM-3", worktree(alone));
  await commit(inChange("LM-3", "alone"), { "one.txt": "1\n" }, "only one");
  expect((await complete("LM-3")).status).toBe(200);
  expect(await subjects(alone)).toEqual(["only one", "init"]);
  await changeWith(api, "LM-4", worktree(alone));
  expect(existsSync(inChange("LM-4", "alone", "one.txt"))).toBe(true);
});

test("work starts from what landed here before, which the remote does not have", async () => {
  await changeWith(api, "LM-5", worktree(shop, local));
  await commit(inChange("LM-5", "shop"), { "one.txt": "1\n" });
  expect((await complete("LM-5")).status).toBe(200);
  await changeWith(api, "LM-6", worktree(shop, local), worktree(site));
  expect(existsSync(inChange("LM-6", "shop", "one.txt"))).toBe(true);
  // One for a pull request starts where the remote is.
  await changeWith(api, "LM-7", worktree(shop));
  expect(existsSync(inChange("LM-7", "shop", "one.txt"))).toBe(false);
});

test("a conflict stands in the way, and nothing is merged", async () => {
  const main = await git(shop, "rev-parse", "main");
  await commit(inChange("LM-6", "shop"), { "README.md": "of the change\n" });
  await commit(shop, { "README.md": "of somebody else\n" }, "meanwhile");
  const refused = await complete("LM-6");
  expect(refused.status).toBe(409);
  const texts = refused.body.reasons.map(({ text }: { text: string }) => text);
  expect(texts).toContain("shop: conflicts with main in README.md: merge main into the change first");
  // That it is nowhere else is a reason too, as it is not about to be merged.
  expect(texts.join()).toContain("shop: commits that were never pushed");
  expect(await git(shop, "rev-parse", "main~1")).toBe(main);
  await git(inChange("LM-6", "shop"), "merge", "--quiet", "-X", "ours", "main");
});

test("one repository lands here and another by its pull request, and what failed goes on from there", async () => {
  await commit(inChange("LM-6", "site"), { "site.txt": "x\n" });
  await git(inChange("LM-6", "site"), "push", "--quiet", "-u", "origin", "LM-6");
  const pr = { number: 7, title: "Work", url: "https://github.com/acme/site/pull/7", state: "OPEN" };
  await corvi.write("gh/site.json", JSON.stringify([{ ...pr, mergeable: "MERGEABLE" }]));
  // What the user has there and did not commit.
  await put(shop, { "README.md": "not committed\n" });
  const failed = await complete("LM-6");
  expect(failed.status).toBe(409);
  expect(failed.body.error).toContain(`main, which is checked out in ${shop}`);
  expect(await readFile(join(shop, "README.md"), "utf8")).toBe("not committed\n");
  expect(await calls()).not.toContain("site pr merge");

  await git(shop, "checkout", "--quiet", "README.md");
  expect((await complete("LM-6")).status).toBe(200);
  expect(await readFile(join(shop, "README.md"), "utf8")).toBe("of the change\n");
  expect(await calls()).toContain("site pr merge 7 --squash");
  const { steps } = (await api.get("/api/changes/LM-6/completion/progress")).body;
  expect(steps.map(({ label }: { label: string }) => label)).toEqual(
    expect.arrayContaining(["merge shop into main", "merge site #7"]),
  );
});

test("trying again after the pull request failed does not merge what landed here a second time", async () => {
  const [near, far] = [
    await repositoryWithRemote(corvi.root(), "near"),
    await repositoryWithRemote(corvi.root(), "far"),
  ];
  await changeWith(api, "LM-10", worktree(near, local), worktree(far));
  await commit(inChange("LM-10", "near"), { "one.txt": "1\n" }, "near one");
  await commit(inChange("LM-10", "near"), { "two.txt": "2\n" }, "near two");
  await commit(inChange("LM-10", "far"), { "far.txt": "x\n" });
  await git(inChange("LM-10", "far"), "push", "--quiet", "-u", "origin", "LM-10");
  const pr = { number: 8, title: "Far", url: "https://github.com/acme/far/pull/8", state: "OPEN" };
  await corvi.write("gh/far.json", JSON.stringify([{ ...pr, mergeable: "MERGEABLE" }]));
  await corvi.write("gh/far.refused", "");
  expect((await complete("LM-10")).status).not.toBe(200);
  expect(await subjects(near)).toEqual(["LM-10", "init"]);

  await rm(join(corvi.root(), "gh/far.refused"));
  expect((await complete("LM-10")).status).toBe(200);
  expect(await subjects(near)).toEqual(["LM-10", "init"]);
});

test("a change whose branch has nothing in common with its work is not ready, and can be cancelled", async () => {
  const apart = await repositoryWithRemote(corvi.root(), "apart");
  const root = await git(apart, "commit-tree", "-m", "elsewhere", "main^{tree}");
  await git(apart, "branch", "elsewhere", root);
  await changeWith(api, "LM-11", worktree(apart, { ...local, base: "main", target: "elsewhere" }));
  await commit(inChange("LM-11", "apart"), { "one.txt": "1\n" });
  const refused = await complete("LM-11");
  expect(refused.status).toBe(409);
  expect(JSON.stringify(refused.body.reasons)).toContain("apart: cannot be merged into elsewhere");
  // What would be lost is told, instead of that git failed.
  const asked = await api.post("/api/changes/LM-11/cancel", {});
  expect(JSON.stringify(asked.body)).toContain("never pushed");
  expect((await api.post("/api/changes/LM-11/cancel", { force: true })).status).toBe(200);
  // And GitHub is not asked whether a pull request stays open.
  expect(await calls()).not.toContain("apart ");
});

test("work that is used in place lands too, and the repository stays on its branch", async () => {
  const own = await repository(corvi.root(), "own");
  await changeWith(api, "LM-8", inPlace(own));
  await commit(own, { "one.txt": "1\n" });
  expect((await complete("LM-8")).status).toBe(200);
  expect(await subjects(own)).toEqual(["work", "init"]);
  expect(await git(own, "branch", "--show-current")).toBe("LM-8");
});

test("how it lands can change while the work goes on, and is what cards and agents are told", async () => {
  const folder = inChange("LM-7", "shop");
  // It would be gone if the checkout was made again.
  await put(folder, { "draft.txt": "x\n" });
  expect((await row("LM-7", "github", shop)).children[0].actions).toHaveLength(1);
  const checkouts = [worktree(shop, { ...local, target: "release" })];
  expect((await api.post("/api/changes/LM-7/repos", { checkouts })).status).toBe(200);
  expect(existsSync(join(folder, "draft.txt"))).toBe(true);
  const [{ text }] = (await complete("LM-7")).body.reasons;
  expect(text).toBe("shop: the repository has no branch release of its own to merge into");

  await git(shop, "branch", "release", "main");
  expect((await row("LM-7", "git", shop)).detail).toContain("merges into release here");
  const [pull] = (await row("LM-7", "github", shop)).children;
  expect(pull).toMatchObject({ label: "no pull request", detail: "merges into release on this computer" });
  expect(pull.actions ?? []).toEqual([]);
  const created = await api.post("/api/changes/LM-7/cards/github/actions/create", { arg: shop });
  expect(created.status).toBe(400);
  const checks = await api.get("/api/changes/LM-7/checks/await?wait=0");
  expect(checks.body.pulls).toMatchObject([
    { state: "none", problem: "merges into release on this computer" },
  ]);

  await rm(join(folder, "draft.txt"));
  await commit(folder, { "late.txt": "x\n" }, "late");
  expect((await complete("LM-7")).status).toBe(200);
  expect(await git(shop, "show", "--format=", "--name-only", "release")).toBe("late.txt");
  expect(await subjects(shop)).not.toContain("late");
});

test("no other word says how work lands", async () => {
  const made = await api.post("/api/changes", {
    id: "LM-9",
    checkouts: [worktree(shop, { merge: "rebase" })],
  });
  expect(made.status).toBe(400);
  expect(made.body.error).toContain("rebase");
});
