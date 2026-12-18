/** Where a harness profile's include/exclude entries point: which entries are paths rather than
 * names, and how a relative one resolves against the file's scope (its workspace or checkout) and
 * `~` against the home directory. Profile semantics, the same for every harness with sections. */
import type { HarnessProfileFields, HarnessProfileSection } from "./harnessProfileFields.ts";
import { withoutTrailingSlashes } from "./environmentTypes.ts";
import { normalizePath } from "./paths.ts";

export const joinPath = (base: string, entry: string): string => `${withoutTrailingSlashes(base)}/${entry}`;

/** Whether an entry names a path rather than an item in a base catalogue. */
export const isPathEntry = (entry: string): boolean =>
  entry === "." ||
  entry === ".." ||
  entry === "~" ||
  entry.startsWith("./") ||
  entry.startsWith("../") ||
  entry.startsWith("~/") ||
  entry.startsWith("/") ||
  entry.includes("/") ||
  entry.includes("\\");

/** Resolve a path entry against the file's scope root, expanding `~` from the home directory.
 * `undefined` when a relative path has no scope root (a built-in profile). */
export const resolvePathEntry = (
  entry: string,
  scopeBase: string | undefined,
  homeDir: string,
): string | undefined => {
  if (entry === "~") return normalizePath(homeDir);
  if (entry.startsWith("~/")) return normalizePath(joinPath(homeDir, entry.slice(2)));
  if (entry.startsWith("/")) return normalizePath(entry);
  return scopeBase === undefined ? undefined : normalizePath(joinPath(scopeBase, entry));
};

export const isPackagePathEntry = (entry: string): boolean =>
  entry === "." ||
  entry === ".." ||
  entry.startsWith("./") ||
  entry.startsWith("../") ||
  entry.startsWith("/") ||
  entry.startsWith("~/") ||
  entry === "~";

/** Resolve a subagent profile's relative include/exclude paths against the profile file's scope,
 * leaving names alone. The merged profile keeps its own paths relative to the profile file. */
export const resolveOverlayPaths = (
  fields: HarnessProfileFields,
  scopeBase: string | undefined,
  homeDir: string,
): HarnessProfileFields => {
  const section = <Mode extends string>(
    value: HarnessProfileSection<Mode>,
    pathLike: (entry: string) => boolean,
  ): HarnessProfileSection<Mode> => ({
    ...(value.mode === undefined ? {} : { mode: value.mode }),
    include: value.include.map((entry) =>
      pathLike(entry) ? (resolvePathEntry(entry, scopeBase, homeDir) ?? entry) : entry,
    ),
    exclude: value.exclude.map((entry) =>
      pathLike(entry) ? (resolvePathEntry(entry, scopeBase, homeDir) ?? entry) : entry,
    ),
  });
  return {
    ...fields,
    extensions: section(fields.extensions, isPathEntry),
    skills: section(fields.skills, isPathEntry),
    packages: section(fields.packages, isPackagePathEntry),
  };
};
