import { test, expect, beforeAll, afterAll } from "bun:test";
import { chmod, mkdir, rename, rm, symlink } from "node:fs/promises";
import { join, basename } from "node:path";
import { createChange, changeDir } from "../src/change/server/index.ts";
import {
  checkoutFor,
  currentBranch,
  unsafeToRemove,
  repoStates,
  isInPlace,
} from "../src/change/checkouts.ts";
import { setRepos, provisionRepositories } from "../src/change/provisioning.ts";
import {
  checkoutsOf,
  fakeShell,
  runEffect,
  runFileDiff,
  runLocalChanges,
  runSetRepos,
  runSh,
  runShResult,
  runWithShell,
  useOwnChangeRoot,
  commitIn,
  gitRepo,
  withRuntime,
} from "./helpers.ts";
import type { Change } from "@corvi/changes/record";
import type { FileChange } from "@corvi/contracts/integrations/review";
/**
 * Editing the repositories of a change moves real worktrees around, and the ways it can go wrong
 * all end in lost work: a removal that throws away commits nobody else has, a mode change that
 * silently deletes the branch it was meant to keep. Those paths are worth real repositories.
 */
let tmp: string;
const changeFor = async (id: string, repos: string[], direct?: string[]): Promise<Change> =>
  runEffect(createChange({ id, branch: `${id}-work`, checkouts: checkoutsOf(repos, direct) }));
beforeAll(async () => {
  // Resolved: on macOS the temporary directory is a symlink, and git reports where it lands.
  tmp = await useOwnChangeRoot("repos");
});
afterAll(async () => {
  await rm(tmp, { recursive: true, force: true });
});
test("adding a repository creates its worktree, removing one takes it away", async () => {
  const a = await gitRepo(tmp, "add-a", { remote: true });
  const b = await gitRepo(tmp, "add-b", { remote: true });
  const change = await changeFor("PROJ-ADD", [a]);
  await runEffect(provisionRepositories(change));
  expect(await runEffect(checkoutFor(change, a))).toBe(join(changeDir(change), "add-a"));
  const added = await runSetRepos(change, checkoutsOf([a, b]));
  expect("change" in added).toBe(true);
  const withBoth = (added as { change: Change }).change;
  expect(await runEffect(checkoutFor(withBoth, b))).toBe(join(changeDir(change), "add-b"));
  // Nothing was committed in b, so dropping it destroys nothing and needs no confirmation.
  const dropped = await runSetRepos(withBoth, checkoutsOf([a]));
  expect("change" in dropped).toBe(true);
  expect(((dropped as { change: Change }).change.checkouts ?? []).map((spec) => spec.path)).toEqual([a]);
  expect(await runEffect(checkoutFor(withBoth, b))).toBeUndefined();
});
test("finding a checkout asks git only where it is: every read of a file in it does", async () => {
  const repo = join(tmp, "only-where");
  const change = await changeFor("PROJ-WHERE", [repo]);
  const shell = fakeShell({
    "git worktree list --porcelain": `worktree ${tmp}/wt\nHEAD ${"a".repeat(40)}\nbranch refs/heads/PROJ-WHERE-work\n`,
  });
  expect(await runWithShell(shell, checkoutFor(change, repo))).toBe(`${tmp}/wt`);
  expect(shell.calls.map((call) => call.cmd.join(" "))).toEqual(["git worktree list --porcelain"]);
});
test("a new worktree gets the IDE state the repository had, pointing at itself", async () => {
  const repo = await gitRepo(tmp, "ide", { remote: true });
  // Ignored, per-machine, written by IntelliJ: never in the clone, so never in the worktree —
  // and only copied there because the repository does ignore it. One that does not would get an
  // untracked directory it can never remove.
  await Bun.write(join(repo, ".gitignore"), ".idea/\n");
  await runSh(["git", "add", ".gitignore"], repo);
  await commitIn(repo, "ignore the IDE");
  // Pushed, because the worktree branches from the remote default: an ignore rule that only
  // exists on your local main is not one the new worktree has.
  await runSh(["git", "push", "--quiet", "origin", "main"], repo);
  await Bun.write(join(repo, ".idea", "workspace.xml"), `<p dir="${repo}/target" />`);
  const change = await changeFor("PROJ-IDE", [repo]);
  await runEffect(provisionRepositories(change));
  const worktree = (await runEffect(checkoutFor(change, repo)))!;
  expect(await Bun.file(join(worktree, ".idea", "workspace.xml")).text()).toBe(
    `<p dir="${worktree}/target" />`,
  );
  // And the worktree is clean: our own copy must never be work you are asked about.
  expect((await runSh(["git", "status", "--porcelain"], worktree)).stdout).toBe("");
});
test("a removal that would lose commits asks first, and loses nothing until it is forced", async () => {
  const repo = await gitRepo(tmp, "unpushed", { remote: true });
  const keep = await gitRepo(tmp, "unpushed-keep", { remote: true });
  const change = await changeFor("PROJ-UNPUSHED", [repo, keep]);
  await runEffect(provisionRepositories(change));
  const worktree = (await runEffect(checkoutFor(change, repo)))!;
  await Bun.write(join(worktree, "work.txt"), "never pushed\n");
  await runSh(["git", "add", "."], worktree);
  await commitIn(worktree, "work nobody else has");
  expect((await runEffect(unsafeToRemove(change, repo)))?.kind).toBe("unpushed");
  // Asked, not done: the worktree and its commit are still there.
  const asked = await runSetRepos(change, checkoutsOf([keep]));
  expect(asked).toEqual({ needsForce: ["unpushed"] });
  expect(await runEffect(checkoutFor(change, repo))).toBe(worktree);
  expect(await Bun.file(join(worktree, "work.txt")).exists()).toBe(true);
  const forced = await runSetRepos(change, checkoutsOf([keep]), true);
  expect("change" in forced).toBe(true);
  expect(await runEffect(checkoutFor(change, repo))).toBeUndefined();
});
test("uncommitted work refuses the removal outright, forced or not", async () => {
  const repo = await gitRepo(tmp, "dirty", { remote: true });
  const keep = await gitRepo(tmp, "dirty-keep", { remote: true });
  const change = await changeFor("PROJ-DIRTY", [repo, keep]);
  await runEffect(provisionRepositories(change));
  const worktree = (await runEffect(checkoutFor(change, repo)))!;
  await Bun.write(join(worktree, "README.md"), "not finished\n");
  expect(await runEffect(unsafeToRemove(change, repo))).toEqual({
    kind: "dirty",
    text: "uncommitted changes: README.md",
  });
  // Force is for what can be recovered or was asked about; this cannot be recovered at all.
  await expect(runSetRepos(change, checkoutsOf([keep]))).rejects.toThrow(
    "dirty: uncommitted changes: README.md — revert or commit them first",
  );
  await expect(runSetRepos(change, checkoutsOf([keep]), true)).rejects.toThrow(/uncommitted changes/);
  expect(await Bun.file(join(worktree, "README.md")).text()).toBe("not finished\n");
});
test("untracked files ask first, naming them, and go when forced", async () => {
  const repo = await gitRepo(tmp, "untracked", { remote: true });
  const keep = await gitRepo(tmp, "untracked-keep", { remote: true });
  const change = await changeFor("PROJ-UNTRACKED", [repo, keep]);
  await runEffect(provisionRepositories(change));
  const worktree = (await runEffect(checkoutFor(change, repo)))!;
  await Bun.write(join(worktree, "__pycache__", "test.pyc"), "x\n");
  expect(await runEffect(unsafeToRemove(change, repo))).toEqual({
    kind: "untracked",
    text: "untracked files: __pycache__/",
  });
  // The question carries what each repository holds, so the dialog and the CLI can name it.
  expect(await runEffect(setRepos(change, checkoutsOf([keep])))).toEqual({
    _tag: "NeedsForce",
    needsForce: ["untracked"],
    reasons: [{ repository: "untracked", text: "untracked files: __pycache__/" }],
  });
  expect(await runEffect(checkoutFor(change, repo))).toBe(worktree);
  const forced = await runSetRepos(change, checkoutsOf([keep]), true);
  expect("change" in forced).toBe(true);
  expect(await runEffect(checkoutFor(change, repo))).toBeUndefined();
});
/** What an edit reports as failed, with the change it left. */
const failuresOf = async (
  from: Change,
  checkouts: ReturnType<typeof checkoutsOf>,
): Promise<{ change: Change; errors: string[] }> => {
  const result = await runEffect(setRepos(from, checkouts, true));
  if (result._tag !== "Done") throw new Error("the edit asked instead of running");
  return { change: result.change, errors: result.provision.flatMap((entry) => entry.error ?? []) };
};
const STILL_THERE = "its git data may still be there: to try again, add the repository back and remove it";
test("a clone that cannot hand its commits over is never called something to delete", async () => {
  const repo = await gitRepo(tmp, "fails-clone", { remote: true });
  const clones = checkoutsOf([repo]).map((spec) => ({ ...spec, kind: "clone" as const }));
  const change = await runEffect(
    createChange({ id: "PROJ-FAILS-CLONE", branch: "PROJ-FAILS-CLONE-work", checkouts: clones }),
  );
  await runEffect(provisionRepositories(change));
  const clone = (await runEffect(checkoutFor(change, repo)))!;
  await Bun.write(join(clone, "work.txt"), "only here\n");
  await runSh(["git", "add", "."], clone);
  await commitIn(clone, "work nobody else has");
  // The repository it goes back to is away, as on a disk that is not mounted.
  await rename(repo, `${repo}-away`);
  const { change: emptied, errors } = await failuresOf(change, []).finally(() =>
    rename(`${repo}-away`, repo),
  );
  expect(errors).toHaveLength(1);
  expect(errors[0]).toEndWith(STILL_THERE);
  expect(await Bun.file(join(clone, "work.txt")).text()).toBe("only here\n");
  // The advice works, and the commit ends up in the repository.
  const back = await failuresOf(emptied, clones);
  expect(back.errors).toEqual([]);
  expect((await failuresOf(back.change, [])).errors).toEqual([]);
  expect(await Bun.file(join(clone, "work.txt")).exists()).toBe(false);
  expect((await runSh(["git", "show", `${change.branch}:work.txt`], repo)).stdout).toContain("only here");
});
test("a removal that fails says to add the repository back only while there is still a checkout", async () => {
  const locked = await gitRepo(tmp, "fails-whole", { remote: true });
  const halved = await gitRepo(tmp, "fails-halfway", { remote: true });
  const change = await changeFor("PROJ-FAILS", [locked, halved]);
  await runEffect(provisionRepositories(change));
  // Git refuses a locked worktree before it deletes anything.
  const whole = (await runEffect(checkoutFor(change, locked)))!;
  await runSh(["git", "worktree", "lock", whole], locked);
  // A folder that cannot be written stops the deletion, after which git forgets the worktree anyway.
  // It was moved, so what is left is not where the change would make it.
  const remains = join(tmp, "fails-halfway-moved");
  await runSh(["git", "worktree", "move", (await runEffect(checkoutFor(change, halved)))!, remains], halved);
  const stuck = join(remains, "stuck");
  await Bun.write(join(halved, ".git", "info", "exclude"), "stuck\n");
  await Bun.write(join(stuck, "file"), "x\n");
  await chmod(stuck, 0o555);
  const removed = await failuresOf(change, []).finally(() =>
    // As root nothing is stuck and the folder is gone: the assertions below then say so.
    chmod(stuck, 0o755).catch(() => undefined),
  );
  expect(removed.errors).toHaveLength(2);
  expect(removed.errors[0]).toEndWith(STILL_THERE);
  expect(removed.errors[1]).toEndWith(
    `what is left is no longer a checkout: delete ${remains}, then the repository can be checked out again`,
  );
  // Each piece of advice works.
  await runSh(["git", "worktree", "unlock", whole], locked);
  await rm(remains, { recursive: true });
  const back = await failuresOf(removed.change, checkoutsOf([locked, halved]));
  expect(back.errors).toEqual([]);
  expect(await runEffect(checkoutFor(back.change, halved))).toBe(join(changeDir(change), "fails-halfway"));
  expect((await failuresOf(back.change, [])).errors).toEqual([]);
  expect(await Bun.file(join(whole, "README.md")).exists()).toBe(false);
});
test("dropping a checkout used in place asks about uncommitted work instead of refusing", async () => {
  const repo = await gitRepo(tmp, "ask-in-place", { remote: true });
  const keep = await gitRepo(tmp, "ask-keep", { remote: true });
  const change = await changeFor("PROJ-ASK", [repo, keep], [repo]);
  await runEffect(provisionRepositories(change));
  // Uncommitted work in the repository's own checkout: dropping the row destroys nothing — it
  // removes a link — so the work is a question to answer, not a refusal.
  await Bun.write(join(repo, "half-done.txt"), "not finished\n");
  expect(await runSetRepos(change, checkoutsOf([keep]))).toEqual({ needsForce: ["ask-in-place"] });
  expect(await Bun.file(join(repo, "half-done.txt")).exists()).toBe(true);
  // Answered yes, the row goes and the checkout is left exactly as it stands.
  const forced = await runSetRepos(change, checkoutsOf([keep]), true);
  expect("change" in forced).toBe(true);
  expect(await Bun.file(join(repo, "half-done.txt")).exists()).toBe(true);
  expect(await runEffect(currentBranch(repo))).toBe(change.branch);
});
test("switching a repository from worktree to in place moves the work, not deletes it", async () => {
  const repo = await gitRepo(tmp, "switch", { remote: true });
  const change = await changeFor("PROJ-SWITCH", [repo]);
  await runEffect(provisionRepositories(change));
  const worktree = (await runEffect(checkoutFor(change, repo)))!;
  await Bun.write(join(worktree, "committed.txt"), "pushed work\n");
  await runSh(["git", "add", "."], worktree);
  await commitIn(worktree, "work");
  await runSh(["git", "push", "--quiet", "-u", "origin", change.branch], worktree);
  // Pushed, so nothing is at risk and the switch goes through unforced.
  const result = await runSetRepos(change, checkoutsOf([repo], [repo]), false);
  expect("change" in result).toBe(true);
  const direct = (result as { change: Change }).change;
  expect(isInPlace(direct, repo)).toBe(true);
  // The repository itself is now on the branch, with the commit that was made in the worktree.
  expect(await runEffect(currentBranch(repo))).toBe(change.branch);
  expect(await Bun.file(join(repo, "committed.txt")).text()).toBe("pushed work\n");
  // And the change directory links to it instead of holding a checkout of its own.
  expect(await runEffect(checkoutFor(direct, repo))).toBe(repo);
  // The row reads as the spec stands: used where it is, on the change's branch — and the base
  // is what was chosen, not the default the picker would show.
  expect(await runEffect(repoStates(direct))).toMatchObject([
    { location: "original", branch: { kind: "change" } },
  ]);
});
test("a change may be emptied and filled again, which is how a worktree is replaced", async () => {
  // Taking a repository out and putting it back is the way to get a fresh worktree when the one
  // you have is beyond saving, and that has a moment in the middle with nothing in it.
  const repo = await gitRepo(tmp, "last-one", { remote: true });
  const change = await changeFor("PROJ-LAST", [repo]);
  await runEffect(provisionRepositories(change));
  const before = (await runEffect(checkoutFor(change, repo)))!;
  // Emptying is still a removal, and a removal still refuses to throw work away: the way out of
  // a worktree you have made a mess of is to commit or revert first, not to drop it silently.
  await Bun.write(join(before, "README.md"), "uncommitted\n");
  await expect(runSetRepos(change, checkoutsOf([]))).rejects.toThrow(/uncommitted changes/);
  await runSh(["git", "checkout", "--", "README.md"], before);
  const emptied = await runSetRepos(change, checkoutsOf([]));
  expect("change" in emptied).toBe(true);
  const none = (emptied as { change: Change }).change;
  expect((none.checkouts ?? []).map((spec) => spec.path)).toEqual([]);
  expect(await runEffect(checkoutFor(none, repo))).toBeUndefined();
  const refilled = await runSetRepos(none, checkoutsOf([repo]));
  const again = (refilled as { change: Change }).change;
  expect((again.checkouts ?? []).map((spec) => spec.path)).toEqual([repo]);
  // The same place, but a new checkout: this is what re-worktreeing gets you.
  expect(await runEffect(checkoutFor(again, repo))).toBe(before);
  expect(await Bun.file(join(before, "README.md")).exists()).toBe(true);
});
test("switching modes with unpushed commits asks first, and keeps them when forced", async () => {
  const repo = await gitRepo(tmp, "switch-unpushed", { remote: true });
  const change = await changeFor("PROJ-SWITCH-UNPUSHED", [repo]);
  await runEffect(provisionRepositories(change));
  const worktree = (await runEffect(checkoutFor(change, repo)))!;
  await Bun.write(join(worktree, "unpushed.txt"), "only here\n");
  await runSh(["git", "add", "."], worktree);
  await commitIn(worktree, "work nobody else has");
  // The worktree goes either way, so the question is asked, exactly as for a removal.
  expect(await runSetRepos(change, checkoutsOf([repo], [repo]), false)).toEqual({
    needsForce: ["switch-unpushed"],
  });
  // Forced, the mode changes and the commit survives: the branch is kept and checked out in the
  // repository itself, which is the whole point of the switch.
  const result = await runSetRepos(change, checkoutsOf([repo], [repo]), true);
  expect("change" in result).toBe(true);
  expect(await runEffect(currentBranch(repo))).toBe(change.branch);
  expect(await Bun.file(join(repo, "unpushed.txt")).text()).toBe("only here\n");
});
test("an in-place branch does not track the branch it started from", async () => {
  const repo = await gitRepo(tmp, "no-track", { remote: true });
  const change = await changeFor("PROJ-TRACK", [repo], [repo]);
  await runEffect(provisionRepositories(change));
  // Tracking origin/main would make `git push` aim at main, which is the one thing this must
  // never do. A fresh branch has no upstream until it is pushed.
  const upstream = await runShResult(
    ["git", "rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"],
    repo,
  );
  expect(upstream.code).not.toBe(0);
  expect(await runEffect(currentBranch(repo))).toBe(change.branch);
  // And it did start from main, so the work below it is there.
  const base = await runSh(["git", "rev-list", "--count", `origin/main..${change.branch}`], repo);
  expect(base.stdout).toBe("0");
});
test("a removal deletes a branch whose content landed and keeps one whose did not", async () => {
  const merged = await gitRepo(tmp, "branch-merged", { remote: true });
  const open = await gitRepo(tmp, "branch-open", { remote: true });
  const change = await changeFor("PROJ-BRANCH", [merged, open]);
  await runEffect(provisionRepositories(change));
  // Two commits, so no single commit's patch-id matches what a squash merge leaves behind: this
  // is the case that only a simulated merge can prove, and the reason this is Corvi's own rule
  // rather than a plain `git branch -d`.
  const mergedTree = (await runEffect(checkoutFor(change, merged)))!;
  await Bun.write(join(mergedTree, "one.txt"), "1\n");
  await runSh(["git", "add", "."], mergedTree);
  await commitIn(mergedTree, "first");
  await Bun.write(join(mergedTree, "two.txt"), "2\n");
  await runSh(["git", "add", "."], mergedTree);
  await commitIn(mergedTree, "second");
  // The remote's main gets the same content in one commit, as `gh pr merge --squash` leaves it.
  await runSh(["git", "merge", "--squash", change.branch], merged);
  await commitIn(merged, "squash the branch");
  await runSh(["git", "push", "--quiet", "origin", "main"], merged);
  await runSh(["git", "fetch", "--quiet", "origin"], merged);
  // The other branch holds a commit nobody else has: real work, and it stays. It is deliberately
  // never pushed, so pushing-and-losing is not what is under test — the question is.
  const openTree = (await runEffect(checkoutFor(change, open)))!;
  await Bun.write(join(openTree, "open.txt"), "still to land\n");
  await runSh(["git", "add", "."], openTree);
  await commitIn(openTree, "not merged yet");
  // The squash-merged branch is not a warning: the cheap proofs call it diverged (its commits are
  // neither ancestors nor patch-identical), so the simulated merge is what proves the content
  // landed — and nothing is asked of anyone.
  expect(await runEffect(unsafeToRemove(change, merged))).toBeUndefined();
  const dropped = await runSetRepos(change, checkoutsOf([open]));
  expect("change" in dropped).toBe(true);
  expect(await runEffect(checkoutFor(change, merged))).toBeUndefined();
  // Nothing left to contribute: gone, so a completed change does not leave a branch per repo.
  expect((await runSh(["git", "branch", "--list", change.branch], merged)).stdout).toBe("");
  // The unmerged branch still asks — its commits exist nowhere else — and forcing keeps the
  // branch, which is what the commits are findable by.
  const remaining = (dropped as { change: Change }).change;
  expect(await runSetRepos(remaining, checkoutsOf([]), false)).toEqual({ needsForce: ["branch-open"] });
  const emptied = await runSetRepos(remaining, checkoutsOf([]), true);
  expect("change" in emptied).toBe(true);
  expect(await runEffect(checkoutFor(change, open))).toBeUndefined();
  const kept = await runSh(["git", "branch", "--list", "--format=%(refname:short)", change.branch], open);
  expect(kept.stdout.trim()).toBe(change.branch);
});
test("a branch whose merge conflicts with main is kept, not forced away", async () => {
  const repo = await gitRepo(tmp, "conflict", { remote: true });
  const change = await changeFor("PROJ-CONFLICT", [repo]);
  await runEffect(provisionRepositories(change));
  // Both sides change the same file, so there is no patch-identical commit to find and no merge
  // that lands on main's tree: the branch cannot be proven to have landed anywhere.
  const worktree = (await runEffect(checkoutFor(change, repo)))!;
  await Bun.write(join(worktree, "README.md"), "branch version\n");
  await runSh(["git", "add", "."], worktree);
  await commitIn(worktree, "branch version");
  await Bun.write(join(repo, "README.md"), "main version\n");
  await runSh(["git", "add", "."], repo);
  await commitIn(repo, "main version");
  await runSh(["git", "push", "--quiet", "origin", "main"], repo);
  await runSh(["git", "fetch", "--quiet", "origin"], repo);
  const emptied = await runSetRepos(change, checkoutsOf([]), true);
  expect("change" in emptied).toBe(true);
  expect(await runEffect(checkoutFor(change, repo))).toBeUndefined();
  // Doubt keeps the branch: the commit exists only there, and a removal that guessed would
  // delete the only pointer to it.
  const kept = await runSh(["git", "branch", "--list", "--format=%(refname:short)", change.branch], repo);
  expect(kept.stdout.trim()).toBe(change.branch);
});
test("a worktree from before Corvi owned the path is adopted, not migrated", async () => {
  // A change provisioned when wt owned the layout has an ordinary git worktree at exactly the path
  // Corvi computes now, plus a wt.toml beside change.json. Both are left as they are: provisioning
  // finds the checkout that is there, and the old config is neither read nor rewritten.
  const repo = await gitRepo(tmp, "legacy", { remote: true });
  const change = await changeFor("PROJ-LEGACY", [repo]);
  const path = join(changeDir(change), basename(repo));
  const config = `worktree-path = "${changeDir(change)}/{{ repo }}"\n`;
  const legacy = join(changeDir(change), "wt.toml");
  await runSh(
    ["git", "-c", "branch.autoSetupMerge=false", "worktree", "add", "-b", change.branch, path, "origin/main"],
    repo,
  );
  await Bun.write(legacy, config);
  await Bun.write(join(path, "made-before-corvi.txt"), "still here\n");
  // The change:created hook, which is what meets a worktree that already exists.
  await runEffect(provisionRepositories(change));
  expect(await runEffect(checkoutFor(change, repo))).toBe(path);
  expect(await Bun.file(join(path, "made-before-corvi.txt")).text()).toBe("still here\n");
  // The repository's own checkout and the change's, and no third one made beside it.
  const listed = await runSh(["git", "worktree", "list", "--porcelain"], repo);
  expect(listed.stdout.match(/^worktree /gm)?.length).toBe(2);
  expect(await Bun.file(legacy).text()).toBe(config);
  // The marker goes before the removal: it is untracked, and a removal refuses a dirty worktree by
  // design, which is not what this test is about.
  await rm(join(path, "made-before-corvi.txt"));
  // And it is removed like any other: the branch had nothing on it, so it goes too.
  const emptied = await runSetRepos(change, checkoutsOf([]));
  expect("change" in emptied).toBe(true);
  expect(await runEffect(checkoutFor(change, repo))).toBeUndefined();
  expect((await runSh(["git", "branch", "--list", change.branch], repo)).stdout).toBe("");
});
test("two repositories with the same name are refused, at creation and at an edit", async () => {
  const first = await gitRepo(tmp, "clash", { remote: true });
  await mkdir(join(tmp, "elsewhere"), { recursive: true });
  const second = join(tmp, "elsewhere", "clash");
  await runSh(["git", "clone", "--quiet", first, second]);
  await runSh(["git", "config", "user.email", "t@t"], second);
  await runSh(["git", "config", "user.name", "t"], second);
  // Both would be filed in the change directory as `clash`, one on top of the other, so the list
  // is refused before anything is created or moved.
  await expect(
    runEffect(
      createChange({ id: "PROJ-CLASH", branch: "PROJ-CLASH", checkouts: checkoutsOf([first, second]) }),
    ),
  ).rejects.toThrow(/share the name clash/);
  const single = await changeFor("PROJ-CLASH-ONE", [first]);
  await runEffect(provisionRepositories(single));
  await expect(runSetRepos(single, checkoutsOf([first, second]), true)).rejects.toThrow(
    /share the name clash/,
  );
  // Refused before anything moved, so the worktree is still where it was.
  expect(await runEffect(checkoutFor(single, first))).toBe(join(changeDir(single), "clash"));
});
test("uncommitted work is listed as git sees it, staged and unstaged apart", async () => {
  const repo = await gitRepo(tmp, "local", { remote: true });
  const change = await changeFor("PROJ-LOCAL", [repo]);
  await runEffect(provisionRepositories(change));
  const worktree = (await runEffect(checkoutFor(change, repo)))!;
  // Nothing yet, which is a state of its own and not an error.
  expect((await runLocalChanges(change, repo)).files).toEqual([]);
  await Bun.write(join(worktree, "README.md"), "local\nedited\n");
  await Bun.write(join(worktree, "added.txt"), "staged\n");
  await Bun.write(join(worktree, "new.txt"), "untracked\n");
  await runSh(["git", "add", "added.txt"], worktree);
  const status = await runLocalChanges(change, repo);
  const by = (path: string): FileChange => status.files.find((f) => f.path === path)!;
  // Alphabetical as a reader reads, not as ASCII sorts: `added.txt` before `README.md`.
  expect(status.files.map((f) => f.path)).toEqual(["added.txt", "new.txt", "README.md"]);
  expect(by("added.txt")).toMatchObject({ staged: true, unstaged: false, index: "A" });
  expect(by("README.md")).toMatchObject({ staged: false, unstaged: true, worktree: "M" });
  // The leading space of an entry's unstaged half survives parsing: v1 porcelain starts such a
  // line with a space, and `sh` trims what a CLI prints.
  expect(by("README.md").path).toBe("README.md");
  expect(by("new.txt")).toMatchObject({ untracked: true, staged: false });
  // A file can be in both lists at once, with different contents in each.
  await runSh(["git", "add", "README.md"], worktree);
  await Bun.write(join(worktree, "README.md"), "local\nedited\nagain\n");
  const both = await runLocalChanges(change, repo);
  expect(both.files.find((f) => f.path === "README.md")).toMatchObject({
    staged: true,
    unstaged: true,
  });
  // And the diff is of one or the other, which is why the staged flag travels with the request.
  const diff = (file: string, staged: boolean, untracked = false): Promise<string> =>
    runFileDiff(change, repo, { file, staged, untracked });
  expect(await diff("README.md", true)).toContain("+edited");
  expect(await diff("README.md", true)).not.toContain("+again");
  expect(await diff("README.md", false)).toContain("+again");
  // git knows nothing about an untracked file, so it is diffed against nothing.
  expect(await diff("new.txt", false, true)).toContain("+untracked");
});

test("removing a checkout a global agent extension links into says so in the edit's answer", async () => {
  const repo = await gitRepo(tmp, "linked", { remote: true });
  const keep = await gitRepo(tmp, "linked-keep", { remote: true });
  const change = await changeFor("PROJ-LINKED", [repo, keep]);
  await runEffect(provisionRepositories(change));
  const worktree = (await runEffect(checkoutFor(change, repo)))!;
  // agy's plugin linked into the worktree, as an install from it leaves it.
  const dirs = { opencode: join(tmp, "linked-ext", "opencode"), antigravity: join(tmp, "linked-ext", "agy") };
  await mkdir(dirs.opencode, { recursive: true });
  await mkdir(dirs.antigravity, { recursive: true });
  await symlink(join(worktree, "agy-plugin"), join(dirs.antigravity, "corvi"));
  // A development instance: it does not repoint, so nothing is run, and it says what will dangle.
  const result = await withRuntime(
    { agentExtensions: { dirs, appRoot: join(tmp, "app"), repoint: false } },
    () => runEffect(setRepos(change, checkoutsOf([keep]))),
  );
  expect(result._tag).toBe("Done");
  const notes = result._tag === "Done" ? result.notes : [];
  expect(notes).toHaveLength(1);
  expect(notes[0]).toStartWith(
    `${basename(worktree)}: Corvi's antigravity extension link points into ${worktree}`,
  );
  expect(await runEffect(checkoutFor(change, repo))).toBeUndefined();
});

test("a removal that fails after the link was seen to still says what was done to it", async () => {
  const repo = await gitRepo(tmp, "linked-locked", { remote: true });
  const keep = await gitRepo(tmp, "linked-locked-keep", { remote: true });
  const change = await changeFor("PROJ-LINKED-LOCKED", [repo, keep]);
  await runEffect(provisionRepositories(change));
  const worktree = (await runEffect(checkoutFor(change, repo)))!;
  const dirs = {
    opencode: join(tmp, "linked-locked-ext", "opencode"),
    antigravity: join(tmp, "linked-locked-ext", "agy"),
  };
  await mkdir(dirs.opencode, { recursive: true });
  await mkdir(dirs.antigravity, { recursive: true });
  await symlink(join(worktree, "agy-plugin"), join(dirs.antigravity, "corvi"));
  // A locked worktree refuses a single `--force`: the removal fails after the links were looked at.
  await runSh(["git", "worktree", "lock", worktree], repo);
  const result = await withRuntime(
    { agentExtensions: { dirs, appRoot: join(tmp, "app"), repoint: false } },
    () => runEffect(setRepos(change, checkoutsOf([keep]))),
  );
  expect(result._tag).toBe("Done");
  if (result._tag !== "Done") return;
  expect(result.provision.some((entry) => !entry.ok && entry.error?.includes("was left behind"))).toBe(true);
  expect(result.notes).toHaveLength(1);
  expect(result.notes[0]).toContain("Corvi's antigravity extension link points into");
  await runSh(["git", "worktree", "unlock", worktree], repo);
});
