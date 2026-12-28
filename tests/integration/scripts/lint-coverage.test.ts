/** Lint must cover every workspace's sources.
 *
 * The `files` globs of oxlint.config.ts decide where the explicit-type rules apply, so extracting a
 * package into a new workspace must not silently exempt it: every workspace package has to match at
 * least one of them. This is the lint-side counterpart of the boundaries check.
 */
import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import config from "../../../oxlint.config.ts";

const root = join(import.meta.dir, "..", "..", "..");

const escapeRegex = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** One glob as an anchored pattern: a double-star slash spans directories including none, `*`
 * and `?` stay inside a path segment, `{a,b}` alternates literals, everything else matches
 * itself. */
const globSource = (glob: string): string => {
  let source = "";
  for (let index = 0; index < glob.length; index++) {
    const char = glob[index] as string;
    if (char === "*" && glob[index + 1] === "*") {
      if (glob[index + 2] === "/") {
        source += "(?:.*/)?";
        index += 2;
      } else {
        source += ".*";
        index += 1;
      }
    } else if (char === "*") {
      source += "[^/]*";
    } else if (char === "?") {
      source += "[^/]";
    } else if (char === "{") {
      const end = glob.indexOf("}", index);
      if (end < 0) {
        source += "\\{";
      } else {
        const alternatives = glob
          .slice(index + 1, end)
          .split(",")
          .map(escapeRegex);
        source += `(?:${alternatives.join("|")})`;
        index = end;
      }
    } else {
      source += escapeRegex(char);
    }
  }
  return `^${source}$`;
};

/** The globs of the overrides that ask for explicit types. */
const lintPatterns: readonly RegExp[] = config.overrides
  .filter((override) => "typescript/explicit-module-boundary-types" in override.rules)
  .flatMap((override) => override.files)
  .map((glob) => new RegExp(globSource(glob)));

/** The workspace groups named in the root manifest's `workspaces` patterns. */
const workspaceGroups = (): readonly string[] => {
  const manifest = readJSON<{ readonly workspaces?: unknown }>(join(root, "package.json"));
  const workspaces = manifest.workspaces;
  const entries = Array.isArray(workspaces)
    ? workspaces
    : workspaces && typeof workspaces === "object" && "packages" in workspaces
      ? (workspaces as { readonly packages?: unknown }).packages
      : undefined;
  if (!Array.isArray(entries)) return [];
  return entries.filter((entry): entry is string => typeof entry === "string");
};

function readJSON<T>(path: string): T {
  return JSON.parse(readFileSync(path, "utf8")) as T;
}

/** Every package directory the workspace patterns name. */
const workspacePackages = (): readonly string[] => {
  const dirs: string[] = [];
  for (const pattern of workspaceGroups()) {
    const star = pattern.lastIndexOf("*");
    if (star < 0) continue;
    const group = join(root, pattern.slice(0, star));
    for (const entry of readdirSync(group, { withFileTypes: true })) {
      if (entry.isDirectory()) dirs.push(join(group, entry.name));
    }
  }
  return dirs;
};

/** The package's TypeScript sources, skipping build and dependency directories. */
const sourceFiles = (packageDir: string): readonly string[] => {
  const files: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === "node_modules" || entry.name === "dist") continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (/\.tsx?$/.test(entry.name)) files.push(path);
    }
  };
  walk(packageDir);
  return files;
};

test("every workspace package's sources match a glob of the explicit-type rules", () => {
  expect(lintPatterns.length).toBeGreaterThan(0);
  // A package in Blood alone has none.
  const uncovered = workspacePackages().filter((packageDir) => {
    const paths = sourceFiles(packageDir).map((file) => relative(root, file));
    return paths.length > 0 && !paths.some((path) => lintPatterns.some((pattern) => pattern.test(path)));
  });
  expect(uncovered).toEqual([]);
});
