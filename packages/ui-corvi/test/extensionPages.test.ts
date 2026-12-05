/** The pages the extensions add to a change: where an extension's URL lands once its workspace
 * dropped the extension, and the review tab's line per repository. Which tabs and widgets a
 * workspace offers is the server's (`apps/server/test/review.test.ts`, `notes.test.ts`). */
import { expect, test } from "bun:test";
import type { LocalStatus } from "@corvi/contracts/integrations/review";
import { resolveChangePage } from "../src/change-page/client/changeTabs.ts";
import { summarise } from "../src/integrations/review/LocalPane.tsx";

test("an extension's tab opens while it is offered, and its URL otherwise falls back to the plan", () => {
  // The tab the server offers a workspace with review enabled.
  const review = { id: "review", title: "Changes", extension: "review" } as const;
  expect(resolveChangePage("review", [review])).toEqual({ kind: "tab", tab: review });
  // A workspace that dropped review has no tab for it, and /changes/:id/review is the plan,
  // where a change opens — not a blank page.
  expect(resolveChangePage("review", [])).toEqual({ kind: "plan" });
  // Notes is a widget, not a tab: its old /changes/:id/notes URL is stale and lands on the plan.
  expect(resolveChangePage("notes", [])).toEqual({ kind: "plan" });
});

test("a repository's line says what is uncommitted and what is only here", () => {
  const status = (files: unknown[], unpushed = 0): LocalStatus => ({
    repo: "/r",
    name: "r",
    files: files as never[],
    unpushed,
    tracked: true,
  });
  // "Nothing here" is an answer, and gets a heading of its own rather than being left out.
  expect(summarise(status([]))).toEqual({ text: "clean", state: "ok" });
  expect(summarise(status([1]))).toEqual({ text: "1 change", state: "pending" });
  expect(summarise(status([1, 2]))).toEqual({ text: "2 changes", state: "pending" });
  // A clean repository with commits nobody else has looks finished and is not.
  expect(summarise(status([], 3))).toEqual({ text: "3 unpushed", state: "pending" });
  expect(summarise(status([1], 2))).toEqual({ text: "1 change, 2 unpushed", state: "pending" });
  expect(summarise({ ...status([]), error: "no worktree" })).toEqual({
    text: "no worktree",
    state: "error",
  });
  // Not asked yet is not the same as clean.
  expect(summarise(undefined)).toEqual({ text: "…", state: "none" });
});
