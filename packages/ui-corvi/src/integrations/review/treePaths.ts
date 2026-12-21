import type { FileRootRef } from "@corvi/contracts/files";

/** The paths of a file tree: relative to its root, "/" between names, the root itself "". */

/** Where a path is after the folder `from` moved to `to`: itself when it was not in it. */
export const movedPath = (path: string, from: string, to: string): string =>
  path === from ? to : path.startsWith(`${from}/`) ? `${to}${path.slice(from.length)}` : path;

/** Whether a path is a file or folder that was deleted with `gone`: itself, or inside it. */
export const goneWith = (path: string, gone: string): boolean => path === gone || path.startsWith(`${gone}/`);

/** The root a file of the Files tab is in: the change's checkout of a repository (as the change
 * names it), or — with none — the change's own folder. */
export const rootOf = (changeId: string, repo: string | undefined): FileRootRef =>
  repo === undefined ? { _tag: "change", change: changeId } : { _tag: "checkout", change: changeId, repo };
