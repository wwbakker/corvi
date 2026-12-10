/** The paths of a file tree: relative to its root, "/" between names, the root itself "". */

/** The folders a file is in, outermost first, the root ("") included. */
export const foldersOf = (file: string): string[] => {
  const parts = file.split("/").slice(0, -1);
  return ["", ...parts.map((_, i) => parts.slice(0, i + 1).join("/"))];
};

/** Where a path is after the folder `from` moved to `to`: itself when it was not in it. */
export const movedPath = (path: string, from: string, to: string): string =>
  path === from ? to : path.startsWith(`${from}/`) ? `${to}${path.slice(from.length)}` : path;

/** Whether a path is a file or folder that was deleted with `gone`: itself, or inside it. */
export const goneWith = (path: string, gone: string): boolean => path === gone || path.startsWith(`${gone}/`);
