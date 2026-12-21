import { test, expect, beforeAll, afterAll } from "bun:test";
import { lstat, mkdir, readFile, readdir, rm, symlink } from "node:fs/promises";
import { join } from "node:path";
import { createChange, readChange, changeDir } from "../src/change/server/index.ts";
import { checkoutFor, entryFor } from "../src/change/checkouts.ts";
import { provisionRepositories } from "../src/change/provisioning.ts";
import { Effect } from "effect";
import {
  checkoutsOf,
  runCancel,
  runEffect,
  runSh,
  useOwnChangeRoot,
  commitIn,
  gitRepo,
  withRuntime,
  loggedKinds,
} from "./helpers.ts";
import { reopenChange } from "../src/change/server/index.ts";
import { byWorkOrder, isFinished, CHANGE_STATES, type Change } from "@corvi/changes/record";
/**
 * Cancelling is the other way a change ends: it removes the worktrees. So the things worth pinning
 * down are that no work is lost — uncommitted work is shelved, commits stay on their branch — that
 * it leaves alone everything anyone else can see, and that reopening brings it all back.
 */
let tmp: string;
beforeAll(async () => {
  tmp = await useOwnChangeRoot("cancel");
});
afterAll(async () => {
  await rm(tmp, { recursive: true, force: true });
});
test("the order the lists show changes in", () => {
  const at = (id: string, state: Change["state"], createdAt: string): Change => ({
    id,
    branch: id,
    checkouts: checkoutsOf([]),
    state,
    createdAt,
  });
  // The lifecycle: an idea first, then what you can get on with, then what is with somebody
  // else, then what is stuck.
  const sorted = [
    at("stuck", "Blocked", "2026-01-05T00:00:00Z"),
    at("older", "Implementation", "2026-01-01T00:00:00Z"),
    at("idea", "Ideation", "2026-01-02T00:00:00Z"),
    at("review", "Verification", "2026-01-04T00:00:00Z"),
    at("newer", "Implementation", "2026-01-03T00:00:00Z"),
  ]
    .sort(byWorkOrder)
    .map((c) => c.id);
  expect(sorted).toEqual(["idea", "newer", "older", "review", "stuck"]);
  // A change with no state is one you are working on.
  expect(
    [at("none", undefined, "2026-01-09T00:00:00Z"), at("b", "Blocked", "2026-01-09T00:00:00Z")]
      .sort(byWorkOrder)
      .map((c) => c.id),
  ).toEqual(["none", "b"]);
  // The select offers them in the same order the lists sort by: one order, used twice.
  expect(CHANGE_STATES.slice(0, 3)).toEqual(["Ideation", "Implementation", "Verification"]);
});
test("a change is over when it was completed or cancelled", () => {
  const base = { id: "x", branch: "x", checkouts: checkoutsOf([]), createdAt: "2026-01-01T00:00:00Z" };
  expect(isFinished({ ...base, state: "Implementation" })).toBe(false);
  expect(isFinished({ ...base, state: "Blocked" })).toBe(false);
  expect(isFinished({ ...base, state: "Completed" })).toBe(true);
  expect(isFinished({ ...base, state: "Cancelled" })).toBe(true);
  // The fact, whatever the state says: finishing a change is what sets this.
  expect(isFinished({ ...base, completedAt: "2026-02-02T00:00:00Z" })).toBe(true);
});
test("cancelling takes back the worktree and leaves the branch", async () => {
  const repo = await gitRepo(tmp, "cancel-plain", { remote: true });
  const change = await runEffect(
    createChange({ id: "PROJ-CANCEL", branch: "PROJ-CANCEL-x", checkouts: checkoutsOf([repo]) }),
  );
  // The same checkouts the git extension's change:created hook creates.
  await Effect.runPromise(provisionRepositories(change));
  expect(await runEffect(checkoutFor(change, repo))).toBeDefined();
  const result = await runCancel(change);
  expect("change" in result).toBe(true);
  const cancelled = (result as { change: Change }).change;
  expect(cancelled.state).toBe("Cancelled");
  expect(cancelled.completedAt).toBeDefined();
  expect(isFinished(cancelled)).toBe(true);
  // Once is all: a second cancel says why in its own words, not as somebody's uncommitted work.
  await expect(runCancel(cancelled)).rejects.toThrow(/^already cancelled$/);
  expect(await runEffect(checkoutFor(cancelled, repo))).toBeUndefined();
  // Archived, and still readable: what was abandoned is worth being able to look up.
  expect(await Bun.file(join(changeDir({ id: "PROJ-CANCEL" }), "change.json")).exists()).toBe(false);
  expect((await runEffect(readChange("PROJ-CANCEL")))?.state).toBe("Cancelled");
  // Nothing was committed on it, so the branch had nothing to add and went with the worktree —
  // and the report says so rather than claiming a branch is waiting for you that is not.
  expect((await runSh(["git", "branch", "--list", "PROJ-CANCEL-x"], repo)).stdout).toBe("");
  expect((result as { loose: string[] }).loose.some((l) => l.includes("branch"))).toBe(false);
});
test("cancelling shelves what is uncommitted, asks only about commits nobody else has, and reopening puts it all back", async () => {
  const repo = await gitRepo(tmp, "cancel-work", { remote: true });
  const change = await runEffect(
    createChange({ id: "PROJ-WORK", branch: "PROJ-WORK-x", checkouts: checkoutsOf([repo]) }),
  );
  // The same checkouts the git extension's change:created hook creates.
  await Effect.runPromise(provisionRepositories(change));
  const worktree = (await runEffect(checkoutFor(change, repo)))!;
  // Every kind of work: a changed tracked file, what a local run leaves behind, and a commit
  // nobody else has.
  await Bun.write(join(worktree, "wip.txt"), "work\n");
  await runSh(["git", "add", "."], worktree);
  await commitIn(worktree, "work nobody else has");
  await Bun.write(join(worktree, "README.md"), "edited, not committed\n");
  await Bun.write(join(worktree, "cache", "result.pyc"), "x\n");
  // The files are shelved, so they are not a question; the commits survive on the kept branch,
  // which is worth one question.
  const asked = await runCancel(change);
  expect(asked).toEqual({
    needsForce: ["cancel-work"],
    reasons: [{ repository: "cancel-work", text: "commits that were never pushed" }],
  });
  expect(await readFile(join(worktree, "README.md"), "utf8")).toBe("edited, not committed\n");
  const forced = await runCancel(change, true);
  expect("change" in forced).toBe(true);
  expect(await runEffect(checkoutFor(change, repo))).toBeUndefined();
  expect((await runSh(["git", "log", "-1", "--format=%s", "PROJ-WORK-x"], repo)).stdout).toBe(
    "work nobody else has",
  );
  const loose = (forced as { loose: string[] }).loose;
  expect(loose).toContain("the branch PROJ-WORK-x is kept in cancel-work");
  expect(loose).toContain("the uncommitted work in cancel-work is shelved; reopening the change applies it");
  const archived = (await runEffect(readChange("PROJ-WORK")))!;
  expect(archived.state).toBe("Cancelled");
  expect(archived.cancelledFrom).toBe(change.state ?? "Implementation");
  expect(await readdir(join(tmp, "changes-archive", "PROJ-WORK", "shelves", "cancel-work"))).toHaveLength(1);
  // Reopening: the change, its worktree on the kept branch, and the shelved work.
  const reopened = await runEffect(reopenChange(archived));
  expect(reopened.change.state).toBe(change.state ?? "Implementation");
  // The refused cancel before it is not in the log.
  expect(await loggedKinds(change.id)).toEqual(["change.created", "change.cancelled", "change.reopened"]);
  expect(reopened.change.completedAt).toBeUndefined();
  expect(reopened.restored).toEqual([{ repository: "cancel-work", outcome: { _tag: "Applied" } }]);
  const back = (await runEffect(checkoutFor(reopened.change, repo)))!;
  expect(back).toBe(worktree);
  expect(await readFile(join(back, "README.md"), "utf8")).toBe("edited, not committed\n");
  expect(await readFile(join(back, "cache", "result.pyc"), "utf8")).toBe("x\n");
  expect((await runSh(["git", "log", "-1", "--format=%s"], back)).stdout).toBe("work nobody else has");
  // A clean application removes the shelf: the work lives in the checkout again.
  expect(await readdir(join(tmp, "changes", "PROJ-WORK", "shelves", "cancel-work"))).toHaveLength(0);
});
test("a clone keeps its commits through cancel and reopen, and pushes to the repository's real remote", async () => {
  const repo = await gitRepo(tmp, "cancel-clone", { remote: true });
  const change = await runEffect(
    createChange({
      id: "PROJ-CLONE",
      branch: "PROJ-CLONE-x",
      checkouts: checkoutsOf([repo]).map((spec) => ({ ...spec, kind: "clone" as const })),
    }),
  );
  await Effect.runPromise(provisionRepositories(change));
  const clone = (await runEffect(checkoutFor(change, repo)))!;
  // Where a worktree would be, and a repository of its own: the source has no worktree for it.
  expect(clone).toBe(join(changeDir(change), "cancel-clone"));
  expect((await lstat(join(clone, ".git"))).isDirectory()).toBe(true);
  expect((await runSh(["git", "worktree", "list", "--porcelain"], repo)).stdout).not.toContain(clone);
  expect((await runSh(["git", "branch", "--list", "PROJ-CLONE-x"], repo)).stdout).toBe("");
  // The card reads it as the change's checkout, on its branch with nothing of its own yet.
  const entry = (await runEffect(entryFor(change, repo)))!;
  expect([entry.branch, entry.path, entry.is_main]).toEqual(["PROJ-CLONE-x", clone, false]);
  expect(entry.base_state).toEqual({ own: 0, behind: 0, base: "origin/main" });
  // Its origin is the repository's own remote, so a push from the review tab reaches it.
  const origin = (await runSh(["git", "remote", "get-url", "origin"], repo)).stdout;
  expect((await runSh(["git", "remote", "get-url", "origin"], clone)).stdout).toBe(origin);

  await Bun.write(join(clone, "pushed.txt"), "pushed\n");
  await runSh(["git", "add", "."], clone);
  await commitIn(clone, "work that was pushed");
  await runSh(["git", "push", "--quiet", "-u", "origin", "PROJ-CLONE-x"], clone);
  expect((await runSh(["git", "log", "-1", "--format=%s", "PROJ-CLONE-x"], origin)).stdout).toBe(
    "work that was pushed",
  );
  await Bun.write(join(clone, "wip.txt"), "work\n");
  await runSh(["git", "add", "."], clone);
  await commitIn(clone, "work nobody else has");
  await Bun.write(join(clone, "README.md"), "edited, not committed\n");

  // The same question a worktree asks: the commit that was never pushed.
  const asked = await runCancel(change);
  expect(asked).toEqual({
    needsForce: ["cancel-clone"],
    reasons: [{ repository: "cancel-clone", text: "1 unpushed commit(s)" }],
  });
  const forced = await runCancel(change, true);
  expect("change" in forced).toBe(true);
  expect(await Bun.file(join(clone, "README.md")).exists()).toBe(false);
  // The clone is gone and its branch is in the repository it came from, the commit with it.
  expect((await runSh(["git", "log", "-1", "--format=%s", "PROJ-CLONE-x"], repo)).stdout).toBe(
    "work nobody else has",
  );
  expect((forced as { loose: string[] }).loose).toContain("the branch PROJ-CLONE-x is kept in cancel-clone");

  // Reopening makes the clone again, on the kept branch, with the shelved work applied.
  const archived = (await runEffect(readChange("PROJ-CLONE")))!;
  const reopened = await runEffect(reopenChange(archived));
  expect(reopened.restored).toEqual([{ repository: "cancel-clone", outcome: { _tag: "Applied" } }]);
  const back = (await runEffect(checkoutFor(reopened.change, repo)))!;
  expect(back).toBe(clone);
  expect((await lstat(join(back, ".git"))).isDirectory()).toBe(true);
  expect((await runSh(["git", "log", "-1", "--format=%s"], back)).stdout).toBe("work nobody else has");
  expect(await readFile(join(back, "README.md"), "utf8")).toBe("edited, not committed\n");
  // It is measured against the remote's branch again, one commit ahead of what was pushed.
  expect((await runSh(["git", "rev-list", "--count", "@{upstream}..HEAD"], back)).stdout).toBe("1");
});
test("a change cannot be declared finished by hand", async () => {
  // The select offers the states you are in; this is where that is true rather than merely
  // displayed. Picking "Completed" from a list would set the word without merging anything,
  // removing a worktree or archiving the change.
  const { applyPatch } = await import("../src/change/server/index.ts");
  const change = await runEffect(
    createChange({
      id: "PROJ-HAND",
      branch: "PROJ-HAND-x",
      checkouts: checkoutsOf([await gitRepo(tmp, "cancel-byhand", { remote: true })]),
    }),
  );
  expect(() => applyPatch(change, { state: "Completed" })).toThrow(/completing or cancelling/);
  expect(() => applyPatch(change, { state: "Cancelled" })).toThrow(/completing or cancelling/);
  expect(() => applyPatch(change, { state: "Nonsense" })).toThrow(/unknown state/);
  // Ideation is an ordinary manual phase: it is entered from any other one, and left for any
  // other one, by hand.
  expect(applyPatch(change, { state: "Ideation" }).state).toBe("Ideation");
  const idea = await runEffect(
    createChange({ id: "PROJ-IDEATION", branch: "PROJ-IDEATION-x", state: "Ideation" }),
  );
  expect(applyPatch(idea, { state: "Verification" }).state).toBe("Verification");
  expect(applyPatch(idea, { state: "Blocked" }).state).toBe("Blocked");
  expect(applyPatch(idea, { state: "Implementation" }).state).toBe("Implementation");
  // The states you work in are still yours to set, and so is the name.
  expect(applyPatch(change, { state: "Blocked" }).state).toBe("Blocked");
  expect(applyPatch(change, { title: "Something I called it" })).toMatchObject({
    title: "Something I called it",
    titleEdited: true,
  });
  // Cleared: the ticket may name it again.
  expect(applyPatch(change, { title: "  " }).titleEdited).toBeUndefined();
  // And a change that has ended keeps its state: this is about how it gets there.
  const over = { ...change, state: "Cancelled" as const, completedAt: "2026-01-01T00:00:00Z" };
  expect(applyPatch(over, { title: "renamed afterwards" }).state).toBe("Cancelled");
});
test("a change that is over is read, not acted on", async () => {
  const { repoStatusOf, cardForExtension } = await import("../src/integrations/index.ts");
  const repo = await gitRepo(tmp, "cancel-readonly", { remote: true });
  // Not provisioned: a repository with no worktree is exactly the row that offers to make one.
  const change = await runEffect(
    createChange({ id: "PROJ-OVER", branch: "PROJ-OVER-x", checkouts: checkoutsOf([repo]) }),
  );
  const git = cardForExtension("git")!;
  const live = await runEffect(repoStatusOf("git", git, change, repo));
  expect(live.flatMap((i) => i.actions ?? []).map((a) => a.label)).toContain("Create worktree");
  const cancelled = ((await runCancel(change)) as { change: Change }).change;
  const after = await runEffect(repoStatusOf("git", git, cancelled, repo));
  // The row stays — what the change touched is worth reading afterwards — but offering to make
  // a worktree for an archived change is offering to half-revive something that is finished.
  expect(after.length).toBe(live.length);
  expect(after.flatMap((i) => i.actions ?? [])).toEqual([]);
});
test("what cancelling leaves alone is said out loud", async () => {
  const repo = await gitRepo(tmp, "cancel-loose", { remote: true });
  const change = await runEffect(
    createChange({
      id: "PROJ-LOOSE",
      branch: "PROJ-LOOSE-x",
      checkouts: checkoutsOf([repo]),
      extensions: { jira: { key: "PROJ-LOOSE" } },
    }),
  );
  // The same checkouts the git extension's change:created hook creates.
  await Effect.runPromise(provisionRepositories(change));
  const result = (await runCancel(change)) as { loose: string[] };
  // The ticket and the branch: a cancelled change that quietly leaves those behind comes back in
  // a week as somebody else's question. (No pull request here: there is no GitHub remote.) The
  // loose ends are gathered from the extensions in load order, so ci's pull-request lines would
  // precede jira's ticket line.
  expect(result.loose).toContain("PROJ-LOOSE is still open in Jira");
});

test("what cancelling did to an agent extension link is a note, not a loose end", async () => {
  const repo = await gitRepo(tmp, "cancel-linked", { remote: true });
  const change = await runEffect(
    createChange({ id: "PROJ-LINKED", branch: "PROJ-LINKED-x", checkouts: checkoutsOf([repo]) }),
  );
  await Effect.runPromise(provisionRepositories(change));
  const worktree = (await runEffect(checkoutFor(change, repo)))!;
  const dirs = { opencode: join(tmp, "linked-ext", "opencode"), antigravity: join(tmp, "linked-ext", "agy") };
  await mkdir(dirs.opencode, { recursive: true });
  await mkdir(dirs.antigravity, { recursive: true });
  await symlink(join(worktree, "agy-plugin"), join(dirs.antigravity, "corvi"));
  const result = (await withRuntime(
    { agentExtensions: { dirs, appRoot: join(tmp, "app"), repoint: false } },
    () => runCancel(change),
  )) as { notes: readonly string[]; loose: string[] };
  expect(result.notes).toHaveLength(1);
  expect(result.notes[0]).toContain("Corvi's antigravity extension link points into");
  expect(result.loose.some((line) => line.includes("extension"))).toBe(false);
});
