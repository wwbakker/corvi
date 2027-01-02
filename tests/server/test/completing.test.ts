/** Completing a change of several repositories: it is done as a whole, or it says what stands in the way,
 * and a part that fails leaves the rest where it was. */
import { beforeAll, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Answer } from "../src/api.ts";
import { changeWith, commit, inPlace, put, worktree } from "../src/checkouts.ts";
import { standIn } from "../src/programs.ts";
import { git, repository, repositoryWithRemote } from "../src/repositories.ts";
import { suite } from "../src/suite.ts";

/** A `gh` for which each repository has one pull request, or none: `gh/<repository>.json` is what the list
 * says of it, `<repository>.refused` why it is not merged. */
const github = (root: string): Promise<void> =>
  standIn(
    root,
    "gh",
    `name=$(basename "$PWD"); pr='${root}/gh/'"$name"
case "$*" in
  "pr list "*) cat "$pr.json" 2>/dev/null || echo '[]' ;;
  "pr merge "*)
    echo "$name" >> '${root}/gh/merged'
    if [ -e "$pr.refused" ]; then cat "$pr.refused" >&2; exit 1; fi
    sed 's/"OPEN"/"MERGED"/' "$pr.json" > "$pr.new" && mv "$pr.new" "$pr.json" ;;
  "pr checks "*) echo '[]' ;;
  "repo view "*) echo "acme/$name" ;;
  "api graphql "*) echo '{"data":{"viewer":{"login":"me"},"repository":{"pullRequest":{"reviewThreads":{"nodes":[]}}}}}' ;;
  "api repos/"*) echo '{"stack":null,"merged":true}' ;;
esac`,
  );

const corvi = suite("suite-completing", { config: { extensions: ["github"] }, before: github });
const { api } = corvi;

let shop = "";
let site = "";
let docs = "";
beforeAll(async () => {
  shop = await repositoryWithRemote(corvi.root(), "shop");
  site = await repositoryWithRemote(corvi.root(), "site");
  docs = await repositoryWithRemote(corvi.root(), "docs");
});

const inChange = (id: string, ...path: string[]): string => join(corvi.root(), "changes", id, ...path);
const complete = (id: string, body: object = {}): Promise<Answer> =>
  api.post(`/api/changes/${id}/complete`, body);
type Reason = { text: string; kind: string };
type Step = { id: string; state: string; detail?: string };
type Progress = { steps: Step[]; error?: string; finishedAt?: string; overridden?: string[] };
const progress = async (id: string): Promise<Progress | null> =>
  (await api.get(`/api/changes/${id}/completion/progress`)).body;
const stateOf = ({ steps }: Progress, id: string): string | undefined =>
  steps.find((step) => step.id === id)?.state;
const there = (id: string): boolean[] =>
  ["shop", "site", "docs"].map((name) => existsSync(inChange(id, name)));
/** What the event log has of checkouts that could not be removed. */
const notRemoved = async (id: string): Promise<{ title: string; detail: string }[]> =>
  (await api.get(`/api/event-log?kind=removal.failed&change=${id}`)).body.events;
const branches = (source: string): Promise<string> => git(source, "branch", "--format=%(refname:short)");

test("work that is not committed stops it, forced or not, and nothing is touched", async () => {
  await changeWith(api, "CP-1", worktree(shop), worktree(site), worktree(docs));
  await commit(inChange("CP-1", "shop"), { "shop.txt": "x\n" });
  await put(inChange("CP-1", "site"), { "README.md": "not committed\n" });
  await put(inChange("CP-1", "docs"), { "new.txt": "untracked\n" });
  const { body: asked } = await api.get("/api/changes/CP-1/completion");
  expect(asked).toMatchObject({ ready: false, toMerge: [] });
  // Each is told with its repository; `reasons` are the same in words only.
  const kinds = asked.tagged.map(({ text, kind }: Reason) => [text.split(":")[0], kind]);
  expect(kinds).toEqual([
    ["shop", "forceable"],
    ["shop", "forceable"],
    ["site", "hard"],
    ["docs", "forceable"],
  ]);
  expect(asked.reasons).toEqual(asked.tagged.map(({ text }: Reason) => text));

  const refused = await complete("CP-1");
  expect(refused.status).toBe(409);
  expect(refused.body.reasons.map(({ kind }: Reason) => kind)).toEqual(kinds.map((one: string[]) => one[1]));
  expect(refused.text).toContain("README.md");
  const forced = await complete("CP-1", { force: true });
  expect(forced.status).toBe(400);
  expect(forced.body.error).toContain("README.md");
  expect(there("CP-1")).toEqual([true, true, true]);
  // It never began.
  expect(await progress("CP-1")).toBeNull();
  expect((await api.get("/api/changes/CP-1")).body.completedAt).toBeUndefined();
});

test("commits that are only here can be left behind when asked, and are still on their branch", async () => {
  await git(inChange("CP-1", "site"), "checkout", "--quiet", "README.md");
  const refused = await complete("CP-1");
  expect(refused.status).toBe(409);
  const reasons: Reason[] = refused.body.reasons;
  expect(new Set(reasons.map(({ kind }) => kind))).toEqual(new Set(["forceable"]));
  const done = await complete("CP-1", { force: true });
  expect(done.status).toBe(200);
  expect(done.body.change).toMatchObject({ id: "CP-1", state: "Completed" });
  // What was passed over is told, and kept with the change.
  const { overridden = [], ...record } = (await progress("CP-1"))!;
  expect(overridden).toEqual(reasons.map(({ text }) => text));
  for (const text of overridden) expect(done.body.notes.join()).toContain(text);
  expect(record).toMatchObject({ forced: true, finishedAt: expect.any(String) });
  expect(there("CP-1")).toEqual([false, false, false]);
  // Only a branch without work of its own is taken away.
  expect(await git(shop, "log", "-1", "--format=%s", "CP-1")).toBe("work");
  expect(await branches(site)).toBe("main");
  expect((await complete("CP-1", { force: true })).status).toBe(400);
});

/** A change with a commit in each repository, pushed, and an approved pull request for it. */
const withPullRequests = async (id: string): Promise<void> => {
  await changeWith(api, id, worktree(shop), worktree(site), worktree(docs));
  for (const [at, name] of ["shop", "site", "docs"].entries()) {
    await commit(inChange(id, name), { [`${id}.txt`]: "x\n" });
    await git(inChange(id, name), "push", "--quiet", "-u", "origin", id);
    const pr = {
      number: at + 1,
      title: "Work",
      url: `https://github.com/acme/${name}/pull/${at + 1}`,
      state: "OPEN",
      isDraft: false,
      reviewDecision: "APPROVED",
      mergeable: "MERGEABLE",
    };
    await corvi.write(`gh/${name}.json`, JSON.stringify([pr]));
  }
  await rm(join(corvi.root(), "gh", "merged"), { force: true });
};
/** The repositories whose pull request was asked to be merged, in order. */
const merged = async (): Promise<string[]> =>
  (await readFile(join(corvi.root(), "gh", "merged"), "utf8")).trim().split("\n");

test("a merge that is refused stops the ones after it, and trying again goes on from there", async () => {
  await withPullRequests("CP-2");
  await corvi.write("gh/site.refused", "the base branch was modified");
  const failed = await complete("CP-2");
  expect(failed.status).toBeGreaterThanOrEqual(400);
  expect(failed.body.error).toContain("the base branch was modified");
  expect(await merged()).toEqual(["shop", "site"]);
  expect(there("CP-2")).toEqual([true, true, true]);
  const stopped = (await progress("CP-2"))!;
  expect(stopped).toMatchObject({ finishedAt: expect.any(String) });
  expect(stopped.error).toContain("the base branch was modified");
  expect(stopped.steps.map(({ id, state }) => [id.replace(/:.*\//, ":"), state])).toEqual([
    ["check", "done"],
    ["merge:shop", "done"],
    ["merge:site", "failed"],
    ["merge:docs", "waiting"],
    ["worktrees", "waiting"],
    ["terminal", "waiting"],
    ["transcripts", "waiting"],
    ["archive", "waiting"],
  ]);
  expect((await api.get("/api/changes/CP-2")).body.state).toBeUndefined();

  await rm(join(corvi.root(), "gh", "site.refused"));
  const done = await complete("CP-2");
  expect(done.status).toBe(200);
  // What was merged is not merged twice.
  expect(await merged()).toEqual(["shop", "site", "site", "docs"]);
  expect((await progress("CP-2"))!.steps.every(({ state }) => state === "done")).toBe(true);
  expect(there("CP-2")).toEqual([false, false, false]);
  expect(await corvi.json("changes-archive", "CP-2", "change.json")).toMatchObject({ state: "Completed" });
});

test("a worktree that cannot be removed leaves the change open, with what is left of it", async () => {
  await changeWith(api, "CP-3", worktree(shop), worktree(site), worktree(docs));
  // As git does itself for one on a disk that is not always there.
  await git(site, "worktree", "lock", inChange("CP-3", "site"));
  const failed = await complete("CP-3");
  expect(failed.status).toBe(500);
  expect(there("CP-3")).toEqual([false, true, true]);
  const stopped = (await progress("CP-3"))!;
  expect(stopped.error).toBe(failed.body.error);
  expect(stateOf(stopped, "worktrees")).toBe("failed");
  expect(stateOf(stopped, "archive")).toBe("waiting");
  expect((await api.get("/api/changes/CP-3")).body.state).toBeUndefined();
  const [event, ...others] = await notRemoved("CP-3");
  expect(others).toEqual([]);
  expect(event).toMatchObject({ title: "The checkout of site could not be removed" });
  expect(event!.detail).toBe(`${inChange("CP-3", "site")}: ${failed.body.error}`);
  // Read from the change's folder: it says the same after a restart.
  await corvi.restart();
  expect(await progress("CP-3")).toEqual(stopped);

  await git(site, "worktree", "unlock", inChange("CP-3", "site"));
  expect((await complete("CP-3", { force: true })).status).toBe(200);
  expect(there("CP-3")).toEqual([false, false, false]);
});

test("a repository that is used where it is stays as it is, also with work in it", async () => {
  const own = await repository(corvi.root(), "own");
  await changeWith(api, "CP-4", worktree(shop), inPlace(own));
  await put(own, { "README.md": "not committed\n" });
  const done = await complete("CP-4");
  expect(done.status).toBe(200);
  expect(await readFile(join(own, "README.md"), "utf8")).toBe("not committed\n");
  expect(await git(own, "branch", "--show-current")).toBe("CP-4");
});

test("a worktree that cancelling cannot remove is in the event log", async () => {
  await changeWith(api, "CP-5", worktree(shop), worktree(site));
  await git(site, "worktree", "lock", inChange("CP-5", "site"));
  const failed = await api.post("/api/changes/CP-5/cancel", { force: true });
  expect(failed.status).toBe(500);
  expect((await notRemoved("CP-5")).map(({ title }) => title)).toEqual([
    "The checkout of site could not be removed",
  ]);
  await git(site, "worktree", "unlock", inChange("CP-5", "site"));
  expect((await api.post("/api/changes/CP-5/cancel", { force: true })).status).toBe(200);
  expect(await notRemoved("CP-5")).toHaveLength(1);
});

/** A build in a checkout that git does not see, and of which it cannot delete a part. */
const build = async (id: string): Promise<string> => {
  await commit(inChange(id, "shop"), { ".gitignore": "build/\n" });
  const folder = inChange(id, "shop", "build");
  await mkdir(folder);
  await writeFile(join(folder, "app.bin"), Buffer.alloc(51 * 1024 * 1024, "x"));
  await chmod(folder, 0o555);
  return folder;
};
const STAYED = expect.stringMatching(/^shop \(\d+ MB\) stayed in the folder of the change/);
const archiveStep = async (id: string): Promise<Step | undefined> =>
  (await progress(id))!.steps.find((step) => step.id === "archive");

test.skipIf(process.getuid?.() === 0)(
  "a checkout of which git removed only a part is told when completing goes on without it",
  async () => {
    await changeWith(api, "CP-HALF", worktree(shop));
    const folder = await build("CP-HALF");
    expect((await complete("CP-HALF", { force: true })).status).toBe(500);
    await chmod(folder, 0o755);
    // Git does not know the worktree any more, so there is nothing to remove for it.
    expect(await git(shop, "worktree", "list")).not.toContain("CP-HALF");
    const done = await complete("CP-HALF", { force: true });
    expect(done.status).toBe(200);
    expect(done.body.notes).toContainEqual(STAYED);
    expect(await archiveStep("CP-HALF")).toMatchObject({ state: "done", detail: STAYED });
    expect(existsSync(join(corvi.root(), "changes-archive", "CP-HALF", "shop", "build", "app.bin"))).toBe(
      true,
    );
  },
);

test.skipIf(process.getuid?.() === 0)(
  "so is one of a repository that was taken out of the change before",
  async () => {
    for (const [id, end] of [
      ["CP-OUT", "complete"],
      ["CP-OFF", "cancel"],
    ] as const) {
      await changeWith(api, id, worktree(shop));
      const folder = await build(id);
      const out = await api.post(`/api/changes/${id}/repos`, { checkouts: [], force: true });
      expect(out.status).toBe(200);
      await chmod(folder, 0o755);
      const done = await api.post(`/api/changes/${id}/${end}`, { force: true });
      expect(done.status).toBe(200);
      expect(done.body.notes).toContainEqual(STAYED);
    }
  },
);

test("a change that leaves nothing says nothing of it", async () => {
  await changeWith(api, "CP-CLEAN", worktree(shop));
  await corvi.write("changes/CP-CLEAN/mockups/a.html", "x");
  const done = await complete("CP-CLEAN");
  expect(done.status).toBe(200);
  expect(done.body.notes.join()).not.toContain("stayed");
  expect((await archiveStep("CP-CLEAN"))!.detail ?? "").toBe("");
});

test("a trial of a benchmark is never merged, forced or not", async () => {
  const trial = { benchmark: "efforts", task: "login", approach: "high" };
  const made = await api.post("/api/changes", { id: "CP-TRIAL", trial, checkouts: [worktree(shop)] });
  expect(made.status).toBe(201);
  const before = await git(shop, "rev-parse", "main");
  const { body: asked } = await api.get("/api/changes/CP-TRIAL/completion");
  expect(asked.ready).toBe(false);
  expect(asked.tagged).toEqual([{ text: expect.stringContaining("efforts"), kind: "hard" }]);
  // Nor is it asked to be activated for that.
  expect((await api.post("/api/changes/CP-TRIAL/deactivate", {})).status).toBe(200);
  expect((await api.get("/api/changes/CP-TRIAL/completion")).body.tagged).toEqual(asked.tagged);
  expect((await api.post("/api/changes/CP-TRIAL/activate", {})).status).toBe(200);
  const refused = [await complete("CP-TRIAL"), await complete("CP-TRIAL", { force: true })];
  expect(refused.map(({ status }) => status)).toEqual([409, 400]);
  for (const { text } of refused) expect(text).toContain("cancel it");
  expect(await git(shop, "rev-parse", "main")).toBe(before);
  expect((await api.post("/api/changes/CP-TRIAL/cancel", { force: true })).status).toBe(200);
});
