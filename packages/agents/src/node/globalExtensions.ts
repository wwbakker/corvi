/** Corvi's agent extensions that are installed globally, and whether an install still works.
 *
 * agy and opencode discover plugins only in their own folder, so `bun run extension:install:*`
 * (`scripts/extension.ts`, which owns the mechanics) links a checkout's extension there. A link
 * outlives its checkout: when the worktree it points into is removed the link dangles, the agent
 * starts without Corvi's plugin, and a subagent's turn never settles. This module says which state
 * an install is in, so a caller can refuse to rely on a broken one and name the fix.
 *
 * claude and pi need nothing here: every pane loads their extension from the running checkout. */
import { lstat, readlink, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join, relative, resolve, dirname, isAbsolute, sep } from "node:path";
import { Effect } from "effect";

import type { Harness } from "@corvi/contracts/harness-profiles";

export type GlobalExtensionName = "opencode" | "antigravity";

/** Plugin directory per global agent extension, captured once at a composition root. */
export type ExtensionDirs = Readonly<Record<GlobalExtensionName, string>>;

/** The global extensions, in the order they are reported. */
export const GLOBAL_EXTENSIONS: readonly GlobalExtensionName[] = ["opencode", "antigravity"];

/** What each install is called in its agent's plugin directory (`scripts/extension.ts`'s
 * `installed`). */
const INSTALLED_NAMES: Readonly<Record<GlobalExtensionName, string>> = {
  opencode: "corvi.ts",
  antigravity: "corvi",
};

/** What agy needs inside its plugin directory to run Corvi's hooks. opencode's install is one link
 * to the entry file, so its target existing is the whole check. */
const REQUIRED_FILES: Readonly<Record<GlobalExtensionName, readonly string[]>> = {
  opencode: [],
  antigravity: ["plugin.json", "hooks.json"],
};

/** What the link's target must be: opencode loads one entry file, agy a plugin directory. */
const TARGET_KIND: Readonly<Record<GlobalExtensionName, "file" | "directory">> = {
  opencode: "file",
  antigravity: "directory",
};

const LABELS: Readonly<Record<GlobalExtensionName, string>> = {
  opencode: "opencode plugin",
  antigravity: "Antigravity plugin",
};

/** Resolve the global agent plugin directories from the environment and home directory. Called
 * once at a composition root, never from inside an operation. */
export const defaultExtensionDirs = (): ExtensionDirs => ({
  opencode: nonEmpty(process.env.OPENCODE_PLUGIN_DIR) ?? join(homedir(), ".config", "opencode", "plugin"),
  antigravity:
    nonEmpty(process.env.ANTIGRAVITY_PLUGIN_DIR) ?? join(homedir(), ".gemini", "config", "plugins"),
});

const nonEmpty = (value: string | undefined): string | undefined =>
  value === undefined || value.trim() === "" ? undefined : value;

/** The environment a `scripts/extension.ts` run needs to install into exactly `dirs`: the same
 * variables `defaultExtensionDirs` reads, so the command writes where Corvi looked. */
export const extensionDirsEnv = (dirs: ExtensionDirs): Readonly<Record<string, string>> => ({
  OPENCODE_PLUGIN_DIR: dirs.opencode,
  ANTIGRAVITY_PLUGIN_DIR: dirs.antigravity,
});

/** The global extension a harness depends on, or undefined when its panes load Corvi's own. */
export const globalExtensionOf = (harness: Harness): GlobalExtensionName | undefined =>
  harness === "antigravity" ? "antigravity" : harness === "opencode" ? "opencode" : undefined;

/** Where an extension's install lives. */
const installPathOf = (name: GlobalExtensionName, dirs: ExtensionDirs): string =>
  join(dirs[name], INSTALLED_NAMES[name]);

/** The state of one install:
 * - `Installed`: a link whose target has everything the agent loads.
 * - `Missing`: nothing at the install path.
 * - `Dangling`: a link whose target is gone.
 * - `Incomplete`: a link whose target is the wrong kind (a directory where opencode needs its
 *   entry file, or the reverse for agy), or lacks files the agent needs.
 * - `Foreign`: a real file or directory, somebody else's: it may work, and is never repointed. */
export type ExtensionInspection =
  | { readonly _tag: "Installed"; readonly path: string; readonly target: string }
  | { readonly _tag: "Missing"; readonly path: string }
  | { readonly _tag: "Dangling"; readonly path: string; readonly target: string }
  | {
      readonly _tag: "Incomplete";
      readonly path: string;
      readonly target: string;
      readonly missing: readonly string[];
    }
  | { readonly _tag: "Foreign"; readonly path: string };

const exists = async (path: string): Promise<boolean> =>
  (await stat(path).catch(() => undefined)) !== undefined;

/** Inspect one install. Never fails: an unreadable path reads as what it looks like from here. */
export const inspectGlobalExtension = (
  name: GlobalExtensionName,
  dirs: ExtensionDirs,
): Effect.Effect<ExtensionInspection> =>
  Effect.promise(async (): Promise<ExtensionInspection> => {
    const path = installPathOf(name, dirs);
    const found = await lstat(path).catch(() => undefined);
    if (found === undefined) return { _tag: "Missing", path };
    if (!found.isSymbolicLink()) return { _tag: "Foreign", path };
    const link = await readlink(path).catch(() => undefined);
    // A link that cannot be read (gone between the two reads, or unreadable) cannot be followed.
    if (link === undefined) return { _tag: "Missing", path };
    const target = isAbsolute(link) ? link : resolve(dirname(path), link);
    const resolved = await stat(path).catch(() => undefined);
    if (resolved === undefined) return { _tag: "Dangling", path, target };
    const kind = TARGET_KIND[name];
    if (kind === "file" ? !resolved.isFile() : !resolved.isDirectory())
      return {
        _tag: "Incomplete",
        path,
        target,
        missing: [kind === "file" ? "an entry file" : "a plugin directory"],
      };
    const missing: string[] = [];
    for (const file of REQUIRED_FILES[name]) {
      if (!(await exists(join(path, file)))) missing.push(file);
    }
    return missing.length > 0
      ? { _tag: "Incomplete", path, target, missing }
      : { _tag: "Installed", path, target };
  });

/** Whether Corvi made this install and may repoint it: a link, whatever its state. */
export const extensionLinked = (inspection: ExtensionInspection): boolean =>
  inspection._tag === "Installed" || inspection._tag === "Dangling" || inspection._tag === "Incomplete";

/** One sentence for an unusable install: what is wrong and the command that fixes it.
 * Undefined for a usable one. */
export const describeExtensionProblem = (
  name: GlobalExtensionName,
  inspection: ExtensionInspection,
): string | undefined => {
  const label = `Corvi's ${LABELS[name]}`;
  const fix = `run \`bun run extension:install:${name}\` from Corvi's checkout`;
  switch (inspection._tag) {
    case "Installed":
    case "Foreign":
      return undefined;
    case "Missing":
      return `${label} is not installed: nothing at ${inspection.path}; ${fix}`;
    case "Dangling":
      return `${label} is not installed: ${inspection.path} points at a missing path (${inspection.target}); ${fix}`;
    case "Incomplete":
      return `${label} is incomplete: ${inspection.path} points at ${inspection.target}, which is missing ${inspection.missing.join(" and ")}; ${fix}`;
  }
};

/** Whether `path` is `directory` or lies inside it, by path arithmetic alone. */
const lexicallyWithin = (directory: string, path: string): boolean => {
  const rel = relative(resolve(directory), resolve(path));
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
};

/** The real path of `path`, or of its nearest ancestor that exists with the rest appended: a link
 * to a removed worktree still resolves through a symlinked parent such as `/var` on macOS. */
const realOrNearest = async (path: string): Promise<string> => {
  const absolute = resolve(path);
  const real = await realpath(absolute).catch(() => undefined);
  if (real !== undefined) return real;
  const parent = dirname(absolute);
  return parent === absolute ? absolute : join(await realOrNearest(parent), relative(parent, absolute));
};

/** Whether `path` is `directory` or lies inside it, as written or once links are resolved: the
 * same directory may be spelled through a symlinked parent (`~/corvi`, `/var` on macOS). */
export const resolvesWithin = (directory: string, path: string): Effect.Effect<boolean> =>
  lexicallyWithin(directory, path)
    ? Effect.succeed(true)
    : Effect.promise(async () => lexicallyWithin(await realOrNearest(directory), await realOrNearest(path)));

/** The global extensions Corvi linked whose target lies inside `directory`: the ones that would
 * dangle if it were removed. */
export const extensionsLinkedInto = (
  dirs: ExtensionDirs,
  directory: string,
): Effect.Effect<readonly GlobalExtensionName[]> =>
  Effect.map(
    Effect.forEach(GLOBAL_EXTENSIONS, (name) =>
      Effect.flatMap(inspectGlobalExtension(name, dirs), (inspection) =>
        extensionLinked(inspection) && "target" in inspection
          ? Effect.map(resolvesWithin(directory, inspection.target), (inside) => (inside ? [name] : []))
          : Effect.succeed([]),
      ),
    ),
    (found) => found.flat(),
  );
