/** Pure parsers for Git porcelain worktree and status outputs. */

/** One worktree entry from `git worktree list --porcelain` that is attached to a local branch. */
export type ParsedWorktree = {
  readonly path: string;
  readonly branch: string;
};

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
