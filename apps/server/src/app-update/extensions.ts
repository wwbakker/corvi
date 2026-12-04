/**
 * Detect which global Corvi agent extensions are currently installed as symlinks, so a worktree
 * switch can offer to repoint them without installing extensions the user never enabled.
 *
 * Mirrors the global install targets in `scripts/extension.ts` (`pi` is no longer installed
 * globally — Corvi panes generate their own agent directory).
 */
import { Effect } from "effect";
import { lstat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

export type GlobalExtensionName = "opencode" | "antigravity";

/** Plugin directory per global agent extension, captured once at the composition root. */
export type ExtensionDirs = Readonly<Record<GlobalExtensionName, string>>;

const INSTALLED_NAMES: Readonly<Record<GlobalExtensionName, string>> = {
  opencode: "corvi.ts",
  antigravity: "corvi",
};

const ORDER: readonly GlobalExtensionName[] = ["opencode", "antigravity"];

/** Resolve the global agent plugin directories from the environment and home directory. Called
 * once at the composition root (`apps/server/src/server.ts`), never from inside an operation. */
export const defaultExtensionDirs = (): ExtensionDirs => ({
  opencode: process.env.OPENCODE_PLUGIN_DIR ?? join(homedir(), ".config", "opencode", "plugin"),
  antigravity: process.env.ANTIGRAVITY_PLUGIN_DIR ?? join(homedir(), ".gemini", "config", "plugins"),
});

const isSymlink = async (path: string): Promise<boolean> => {
  try {
    return (await lstat(path)).isSymbolicLink();
  } catch {
    return false;
  }
};

/** Global agent extensions that are currently installed as symlinks in `dirs`. */
export const detectInstalledExtensions = (
  dirs: ExtensionDirs | undefined,
): Effect.Effect<readonly GlobalExtensionName[]> =>
  dirs === undefined
    ? Effect.succeed([])
    : Effect.promise(async () => {
        const installed: GlobalExtensionName[] = [];
        for (const name of ORDER) {
          if (await isSymlink(join(dirs[name], INSTALLED_NAMES[name]))) installed.push(name);
        }
        return installed;
      });
