/**
 * Path and entry helpers the Pi environment planner shares: safe segments, normalization, containment, path-entry resolution and warning de-duplication.
 */
import type { HarnessProfileSectionMode } from "@corvi/contracts/harness-profiles";
import type { HarnessProfileSection } from "../harnessProfileFields.ts";
import type { HarnessProfileWarning, ResolvedHarnessProfile } from "../harnessProfileDiscovery.ts";
import { type EnvironmentDirectoryItem } from "../environmentTypes.ts";

export const safeSegment = (value: string): string => {
  // A reversible escape: unsafe characters become `-x<codepoint>`, so two ids that differ only by
  // punctuation cannot land in the same directory. Leading dots are escaped too, so no segment is
  // `.` or `..` and nothing leaves the state tree.
  const cleaned = value
    .replace(/[^A-Za-z0-9._-]/gu, (character) => `-x${character.codePointAt(0)?.toString(16) ?? "0"}`)
    .replace(/^\./u, "-x2e");
  return cleaned.length === 0 ? "unnamed" : cleaned;
};

/** A trailing slash never names anything. Stripped by hand rather than with `/\/+$/`: the regex
 * over a path a repository supplies is quadratic on a long run of slashes. */
export const withoutTrailingSlashes = (path: string): string => {
  let end = path.length;
  while (end > 0 && path.charCodeAt(end - 1) === 0x2f) end -= 1;
  return path.slice(0, end);
};

/** A ref suffix (`@v1.2.0`) is not part of a name. Removed only when the `@` follows the last
 * `/`, so a leading `@scope` and a path's own `@` stay: `/@[^/@]+$/` without the regex. */
export const withoutRefSuffix = (source: string): string => {
  const at = source.lastIndexOf("@");
  if (at <= 0) return source;
  return source.lastIndexOf("/") < at ? source.slice(0, at) : source;
};

/** `<stateDir>/harnesses/<changeId>/<source>/<origin>/<id>` (no origin segment for built-in and
 * global harnesses). The path is stable across regenerations, which is what lets an existing
 * shell find the same profile on its next `pi` start. */
export const generatedEnvironmentDir = (
  stateDir: string,
  changeId: string,
  profile: Pick<ResolvedHarnessProfile, "source" | "origin" | "id">,
): string => {
  const segments = [
    environmentStateDir(stateDir, changeId),
    safeSegment(profile.source),
    ...(profile.origin === undefined ? [] : [safeSegment(profile.origin)]),
    safeSegment(profile.id),
  ];
  return segments.join("/");
};

/** The generated state of one change: everything under it goes when the change is archived. */
export const environmentStateDir = (stateDir: string, changeId: string): string =>
  [withoutTrailingSlashes(stateDir), "harnesses", safeSegment(changeId)].join("/");

export const joinPath = (base: string, entry: string): string => `${withoutTrailingSlashes(base)}/${entry}`;

export const normalizePath = (path: string): string => {
  const absolute = path.startsWith("/");
  const parts: string[] = [];
  for (const part of path.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (parts.length > 0 && parts[parts.length - 1] !== "..") parts.pop();
      else if (!absolute) parts.push("..");
      continue;
    }
    parts.push(part);
  }
  const joined = parts.join("/");
  if (absolute) return `/${joined}`;
  return joined === "" ? "." : joined;
};

export const isWithin = (directory: string, path: string): boolean => {
  const base = normalizePath(directory);
  const candidate = normalizePath(path);
  return candidate === base || candidate.startsWith(`${base}/`);
};

export const lastSegment = (path: string): string => normalizePath(path).split("/").at(-1) ?? path;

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

export const effectiveMode = (section: HarnessProfileSection): HarnessProfileSectionMode =>
  section.mode ?? "all";

export const matchesDirectoryItem = (item: EnvironmentDirectoryItem, entry: string): boolean =>
  item.name === entry || lastSegment(item.path) === entry;

export const dedupe = <T>(values: readonly T[]): readonly T[] => [...new Set(values)];

export const warningKey = (warning: HarnessProfileWarning): string => {
  switch (warning.kind) {
    case "unknown-name":
      return `unknown:${warning.section}:${warning.name}`;
    case "unresolved-path":
      return `path:${warning.section}:${warning.entry}`;
    case "kept-by-corvi":
      return `kept:${warning.section}:${warning.name}`;
    case "unsupported-field":
      return `unsupported:${warning.field}`;
  }
};

export const dedupeWarnings = (
  warnings: readonly HarnessProfileWarning[],
): readonly HarnessProfileWarning[] => {
  const seen = new Set<string>();
  const kept: HarnessProfileWarning[] = [];
  for (const warning of warnings) {
    const key = warningKey(warning);
    if (seen.has(key)) continue;
    seen.add(key);
    kept.push(warning);
  }
  return kept;
};
