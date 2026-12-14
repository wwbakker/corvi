/** Root-relative paths: `/`-separated, `""` for the root, never a leading or trailing slash. */

export const joinPath = (dir: string, name: string): string => (dir === "" ? name : `${dir}/${name}`);

export const parentOf = (path: string): string => {
  const slash = path.lastIndexOf("/");
  return slash < 0 ? "" : path.slice(0, slash);
};

export const nameOf = (path: string): string => path.slice(path.lastIndexOf("/") + 1);

/** Whether `path` is `dir` or somewhere below it. */
export const isWithin = (path: string, dir: string): boolean =>
  dir === "" || path === dir || path.startsWith(`${dir}/`);

/** The directories from the root down to `path`'s parent, root excluded: `a/b/c` gives `a`, `a/b`. */
export const ancestorsOf = (path: string): readonly string[] => {
  const parts = path.split("/").slice(0, -1);
  return parts.map((_, index) => parts.slice(0, index + 1).join("/"));
};

/**
 * A name's stem and its extension, split at the first dot after the start: the type extensions
 * this browser serves are double (`reviewer.subagent.md`), so a copy keeps the whole of it and a
 * rename selects only `reviewer`. A dotfile (`.gitignore`) is all stem.
 */
export const splitName = (name: string): readonly [stem: string, extension: string] => {
  const dot = name.indexOf(".", 1);
  return dot < 0 ? [name, ""] : [name.slice(0, dot), name.slice(dot)];
};

/** A path typed by a person, made root-relative: slashes trimmed and doubled ones collapsed. `null`
 * when it tries to leave the root. */
export const normalizePath = (typed: string): string | null => {
  const parts = typed.split("/").filter((part) => part !== "" && part !== ".");
  if (parts.includes("..")) return null;
  return parts.join("/");
};
