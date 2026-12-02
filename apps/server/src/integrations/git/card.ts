/**
 * Local changes card presentation: human-readable status rows, fast-forward action eligibility,
 * and platform file-manager / IDE openers.
 */
import { basename } from "node:path";
import { Effect } from "effect";

import type { Change, CheckoutSpec } from "@corvi/changes/record";
import { specFor } from "@corvi/changes/record";
import type {
  WidgetActionDto as WidgetAction,
  WidgetItemDto as WidgetItem,
  WidgetStateDto as WidgetState,
} from "@corvi/contracts/api";
import { commandAvailable, isMac } from "../../capabilities/os.ts";
import {
  branchNameOf,
  currentBranch,
  entryFor,
  isDirty,
  type ResolvedBranch,
  type WorktreeEntry,
} from "../../change/checkouts.ts";
import { existingBranch } from "../../change/repositories-layer.ts";

/** The Local changes card's Fast-forward action id. */
export const FAST_FORWARD = "fast-forward";

type Opener = {
  id: string;
  label: string;
  command: (path: string) => string[];
  available?: () => boolean;
};

export const openers: Opener[] = isMac
  ? [
      {
        id: "open-idea",
        label: "Open in IntelliJ",
        command: (path) => ["open", "-a", "IntelliJ IDEA", path],
      },
      { id: "open-finder", label: "Open in Finder", command: (path) => ["open", path] },
    ]
  : [
      {
        id: "open-idea",
        label: "Open in IntelliJ",
        command: (path) => ["idea", path],
        available: () => commandAvailable("idea"),
      },
      {
        id: "open-files",
        label: "Open in Files",
        command: (path) => ["xdg-open", path],
      },
    ];

const openMenu = (repo: string): { id: string; label: string; arg: string }[] =>
  openers.filter((o) => o.available?.() ?? true).map(({ id, label }) => ({ id, label, arg: repo }));

const behindBaseOnly = (base: { readonly own: number; readonly behind: number }): boolean =>
  base.own === 0 && base.behind > 0;

const fastForwardable = (spec: CheckoutSpec | undefined, entry: WorktreeEntry): boolean => {
  if (spec?.branch.kind === "current") return false;
  const tree = entry.working_tree ?? {};
  const dirty = Boolean(tree.staged || tree.modified || tree.untracked);
  const base = entry.base_state;
  return !dirty && base !== undefined && behindBaseOnly(base);
};

const fastForwardAction = (repo: string): WidgetAction => ({
  id: FAST_FORWARD,
  label: "Fast-forward",
  arg: repo,
});

/** Human summary of one checkout and its status severity. */
export function describe(entry: WorktreeEntry): { detail: string; state: WidgetState } {
  const tree = entry.working_tree ?? {};
  const dirty = Boolean(tree.staged || tree.modified || tree.untracked);
  const ahead = entry.remote?.ahead ?? 0;
  const behind = entry.remote?.behind ?? 0;
  const parts = [dirty ? "uncommitted changes" : "clean"];
  if (!entry.remote?.branch) parts.push("no upstream");
  if (ahead) parts.push(`${ahead} unpushed`);
  if (behind) parts.push(`${behind} behind upstream`);
  if (entry.main_state === "integrated") parts.push("merged");
  const base = entry.base_state;
  const diverged = Boolean(base && base.own > 0 && base.behind > 0);
  if (base && diverged)
    parts.unshift(`left alone: ${base.own} of its own, ${base.behind} behind ${base.base}`);
  if (base !== undefined && behindBaseOnly(base)) parts.push(`${base.behind} behind base ${base.base}`);
  return {
    detail: parts.join(", "),
    state: diverged ? "warn" : dirty || ahead || !entry.remote?.branch ? "pending" : "ok",
  };
}

const inPlaceItem = (change: Change, repo: string, spec: CheckoutSpec): Effect.Effect<WidgetItem> =>
  Effect.gen(function* () {
    const label = basename(repo);
    const [branch, dirty] = yield* Effect.all([currentBranch(repo), isDirty(repo)]);
    if (spec.branch.kind === "change" && branch !== change.branch) {
      return {
        label,
        detail: dirty
          ? `in place, on ${branch} with uncommitted changes — commit or stash, then switch to ${change.branch} yourself`
          : `in place, on ${branch}`,
        detailTone: "warn",
        state: "warn",
        actions: [{ id: "add", label: `Switch to ${change.branch}`, arg: repo }],
      };
    }
    const resolved: ResolvedBranch | undefined =
      spec.branch.kind === "existing"
        ? { selected: yield* existingBranch(repo, spec.branch.name) }
        : undefined;
    const expected =
      spec.branch.kind === "existing" ? yield* branchNameOf(change, repo, spec, resolved) : undefined;
    if (spec.branch.kind === "existing" && (!expected || branch !== expected)) {
      return {
        label,
        detail: dirty
          ? `in place, on ${branch} with uncommitted changes — not ${spec.branch.name}`
          : `in place, on ${branch} — not ${spec.branch.name}`,
        detailTone: "warn",
        state: "warn",
        menu: openMenu(repo),
      };
    }
    const entry = yield* entryFor(change, repo, resolved);
    const described = entry
      ? describe(entry)
      : {
          detail: dirty ? "uncommitted changes" : "clean",
          state: (dirty ? "pending" : "ok") as WidgetState,
        };
    const way = spec.branch.kind === "current" ? "current branch" : "in place";
    return {
      label,
      detail: `${way} · ${described.detail} · ${repo}`,
      state: described.state,
      ...(entry && fastForwardable(spec, entry) ? { actions: [fastForwardAction(repo)] } : {}),
      menu: openMenu(repo),
    };
  });

export const repoItem = (change: Change, repo: string): Effect.Effect<WidgetItem> =>
  Effect.gen(function* () {
    const spec = specFor(change, repo);
    if (spec?.location === "original") return yield* inPlaceItem(change, repo, spec);
    const label = basename(repo);
    const entry = yield* entryFor(change, repo);
    if (!entry) {
      return {
        label,
        detail: "no worktree",
        state: "none",
        actions: [{ id: "add", label: "Create worktree", arg: repo }],
      };
    }
    const { detail, state } = describe(entry);
    return {
      label,
      detail: `${detail} · ${entry.path}`,
      state,
      ...(fastForwardable(spec, entry) ? { actions: [fastForwardAction(repo)] } : {}),
      menu: openMenu(repo),
    };
  });
