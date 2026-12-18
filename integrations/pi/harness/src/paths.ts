/**
 * Path and entry helpers the Pi environment planner shares: safe segments, normalization, containment, path-entry resolution and warning de-duplication.
 */
import type { HarnessProfileSectionMode } from "@corvi/contracts/harness-profiles";
import type { HarnessProfileSection } from "@corvi/agents/harness-profile-fields";
import type { HarnessProfileWarning } from "@corvi/agents/harness-profile-discovery";
import { normalizePath } from "@corvi/agents/paths";
import type { EnvironmentDirectoryItem } from "./environmentTypes.ts";

/** A ref suffix (`@v1.2.0`) is not part of a name. Removed only when the `@` follows the last
 * `/`, so a leading `@scope` and a path's own `@` stay: `/@[^/@]+$/` without the regex. */
export const withoutRefSuffix = (source: string): string => {
  const at = source.lastIndexOf("@");
  if (at <= 0) return source;
  return source.lastIndexOf("/") < at ? source.slice(0, at) : source;
};

export const lastSegment = (path: string): string => normalizePath(path).split("/").at(-1) ?? path;

export const effectiveMode = <Mode extends string = HarnessProfileSectionMode>(
  section: HarnessProfileSection<Mode>,
): Mode | "all" => section.mode ?? "all";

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

export { isPathEntry, joinPath, resolvePathEntry } from "@corvi/agents/environment-generation";
