/** Pure parsers for Git porcelain worktree and status outputs. */

/** One worktree entry from `git worktree list --porcelain` that is attached to a local branch. */
export type ParsedWorktree = {
  readonly path: string;
  readonly branch: string;
};

/** Full worktree record from `git worktree list --porcelain`, including detached, bare, and
 * prunable entries. The first entry git prints is always the main checkout (`main: true`). */
export type WorktreeRecord = {
  readonly path: string;
  readonly branch?: string;
  readonly head?: string;
  readonly main: boolean;
  readonly bare: boolean;
  readonly prunable: boolean;
};

/** Parse every worktree block from `git worktree list --porcelain`. */
export function parseWorktreeList(porcelain: string): WorktreeRecord[] {
  const found: WorktreeRecord[] = [];
  let path: string | undefined;
  let branch: string | undefined;
  let head: string | undefined;
  let bare = false;
  let prunable = false;

  const flush = (): void => {
    if (path === undefined) return;
    found.push({
      path,
      ...(branch !== undefined ? { branch } : {}),
      ...(head !== undefined ? { head } : {}),
      main: found.length === 0,
      bare,
      prunable,
    });
    path = undefined;
    branch = undefined;
    head = undefined;
    bare = false;
    prunable = false;
  };

  for (const line of porcelain.split("\n")) {
    if (line.trim() === "") {
      flush();
    } else if (line.startsWith("worktree ")) {
      flush();
      path = line.slice("worktree ".length);
    } else if (line.startsWith("HEAD ")) {
      head = line.slice("HEAD ".length);
    } else if (line.startsWith("branch refs/heads/")) {
      branch = line.slice("branch refs/heads/".length);
    } else if (line === "bare") {
      bare = true;
    } else if (line === "prunable" || line.startsWith("prunable ")) {
      prunable = true;
    }
  }
  flush();
  return found;
}

/** Where each worktree of a repository is, and which branch it holds. Detached worktrees have
 * no branch line and are omitted. */
export function parseWorktrees(porcelain: string): ParsedWorktree[] {
  const found: ParsedWorktree[] = [];
  let path = "";
  for (const line of porcelain.split("\n")) {
    if (line.startsWith("worktree ")) path = line.slice("worktree ".length);
    else if (line.startsWith("branch refs/heads/") && path) {
      found.push({ path, branch: line.slice("branch refs/heads/".length) });
    }
  }
  return found;
}

/** Summary of a working tree from `git status --porcelain=v2 --branch`. */
export type ParsedStatus = {
  readonly staged: boolean;
  readonly modified: boolean;
  readonly untracked: boolean;
  readonly upstream?: string;
  readonly ahead: number;
  readonly behind: number;
};

/** Parse `git status --porcelain=v2 --branch` into working-tree flags and upstream counts. */
export function parseStatus(status: string): ParsedStatus {
  const lines = status.split("\n");
  const upstream = lines.find((l) => l.startsWith("# branch.upstream "))?.slice(18);
  const ab = /^# branch\.ab \+(\d+) -(\d+)/.exec(lines.find((l) => l.startsWith("# branch.ab ")) ?? "");
  // 1 and 2 are tracked changes, u unmerged, ? untracked; the two letters after are the staged
  // and unstaged states, in that order.
  const changes = lines.filter((l) => /^[12u] /.test(l));
  return {
    staged: changes.some((l) => l[2] !== "."),
    modified: changes.some((l) => l[3] !== "."),
    untracked: lines.some((l) => l.startsWith("? ")),
    upstream,
    ahead: Number(ab?.[1] ?? 0),
    behind: Number(ab?.[2] ?? 0),
  };
}
