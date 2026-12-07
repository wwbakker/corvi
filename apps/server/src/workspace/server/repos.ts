import { readdir, stat } from "node:fs/promises";
import { basename, isAbsolute, join, normalize } from "node:path";
import { Effect } from "effect";
import { expandTilde } from "./config.ts";
import { runtimeConfig } from "../../capabilities/runtime.ts";
import type { DirectoryEntryDto as Entry } from "@corvi/contracts/api";
import { remoteDefaultBranch } from "../../change/checkouts.ts";
import { BadRequestError } from "@corvi/contracts/errors";
import { fs, shSoft } from "../../capabilities/effect/support.ts";
import type { WorkspaceDto as Workspace } from "@corvi/contracts/config";
import { workspaceOf } from "./workspaces.ts";

/** An absolute directory as the browser and the settings page speak it: `~` expanded and
 * normalized. There is no root to stay inside — the browser is unbounded — so the only rule left
 * is that a path has to be absolute. A relative one is the caller's mistake and throws the typed
 * taxonomy, the way resolveInRoot did. Purely synchronous, so no Effect wrapper. */
export function resolveDirectory(path: string): string {
  const full = normalize(expandTilde(path));
  if (!isAbsolute(full)) throw new BadRequestError({ message: `not an absolute path: ${path}` });
  return full;
}

/** Whether `path` is a git checkout. A clone has .git as a directory, a worktree as a file: stat
 * covers both. */
const isRepository = (path: string): Effect.Effect<boolean> =>
  fs(() =>
    stat(join(path, ".git")).then(
      () => true,
      () => false,
    ),
  );

/** Directories directly under `dir`. `undefined` means "wherever the browser should open", which
 * is the configured repositories directory. Dot-directories are withheld unless `hidden` asks
 * for them, so the request decides what a listing carries rather than the page filtering it back
 * out — the same shape as everything else here. */
export const browse = (
  dir: string = runtimeConfig().repositoriesDirectory,
  hidden = false,
): Effect.Effect<{ path: string; entries: Entry[] }> =>
  Effect.gen(function* () {
    const full = resolveDirectory(dir);
    const found = yield* fs(() => readdir(full, { withFileTypes: true }));
    const shown = hidden ? found : found.filter((e) => !e.name.startsWith("."));
    const entries = yield* Effect.forEach(
      shown,
      (e) =>
        Effect.gen(function* () {
          const path = join(full, e.name);
          // stat rather than dirent.isDirectory(): a symlinked directory is a directory here.
          // macOS' /etc, /tmp and /var are symlinks, and so is a checkout reached through one;
          // a plain file or a broken link answers false and is not shown.
          const directory = yield* fs(() =>
            stat(path).then(
              (s) => s.isDirectory(),
              () => false,
            ),
          );
          if (!directory) return undefined;
          const isRepo = yield* isRepository(path);
          return { path, name: e.name, isRepo } satisfies Entry;
        }),
      // Unbounded concurrency is deliberate: these per-entry stats are independent.
      { concurrency: "unbounded" },
    );
    return {
      path: full,
      entries: entries
        .filter((entry): entry is Entry => entry !== undefined)
        .sort((a, b) => a.name.localeCompare(b.name)),
    };
  });

/** Branches on the remote, newest first, with the remote's default first of all: what a new
 * branch can start from.
 *
 * Fetched first, and pruned: the branch you want to build on is usually the one a colleague
 * pushed this morning, and a stale list is worse than a slow one — you would pick a base that
 * does not exist or is behind. Tags are skipped, nothing here needs them. */
export const remoteBranches = (repo: string): Effect.Effect<{ branches: string[]; default?: string }> =>
  Effect.gen(function* () {
    yield* shSoft(["git", "fetch", "--quiet", "--prune", "--no-tags", "origin"], repo);
    const fallback = yield* remoteDefaultBranch(repo);
    const r = yield* shSoft(
      ["git", "for-each-ref", "--sort=-committerdate", "--format=%(refname:short)", "refs/remotes"],
      repo,
    );
    // `refs/remotes/origin` itself is the remote's HEAD symref, which shortens to a bare remote
    // name and is not a branch anyone can start from.
    const found = r.stdout.split("\n").filter((b) => b.includes("/") && !b.endsWith("/HEAD"));
    // The default first: it is what nearly every change starts from.
    const branches = fallback ? [fallback, ...found.filter((b) => b !== fallback)] : found;
    return { branches, default: fallback };
  });

/** How many recent repositories the browser offers: enough for the handful a person keeps coming
 * back to, few enough to stay one glance above the listing. */
const RECENT_REPOSITORIES_LIMIT = 8;

/** When a change was last moved along, as its record knows it: the newest of being created,
 * started and finished. A change created weeks ago and started today is today's. All three are
 * ISO timestamps, so the strings order as the times do. */
const lastActivityOf = (change: {
  readonly createdAt: string;
  readonly startedAt?: string;
  readonly completedAt?: string;
}): string =>
  [change.createdAt, change.startedAt, change.completedAt].reduce<string>(
    (latest, at) => (at !== undefined && at > latest ? at : latest),
    change.createdAt,
  );

/** The repositories this workspace's changes used, the most recently active change first, each
 * once. A change without a workspace belongs to the default one, the way every other read places
 * it. A path that is no longer a git checkout is skipped rather than offered: it could not be
 * added. */
export const recentRepositories = (
  changes: readonly {
    readonly workspace?: string;
    readonly createdAt: string;
    readonly startedAt?: string;
    readonly completedAt?: string;
    readonly checkouts?: readonly { readonly path: string }[];
  }[],
  workspace: Workspace,
): Effect.Effect<{ readonly entries: readonly Entry[] }> =>
  Effect.gen(function* () {
    const mostRecentFirst = changes
      .filter((change) => workspaceOf(change).id === workspace.id)
      .sort((a, b) => lastActivityOf(b).localeCompare(lastActivityOf(a)));
    const paths = [
      ...new Set(mostRecentFirst.flatMap((change) => (change.checkouts ?? []).map(({ path }) => path))),
    ];
    const entries: Entry[] = [];
    for (const path of paths) {
      if (entries.length === RECENT_REPOSITORIES_LIMIT) break;
      if (yield* isRepository(path)) entries.push({ path, name: basename(path), isRepo: true });
    }
    return { entries };
  });
