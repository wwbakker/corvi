/**
 * The product's own name, in one place.
 *
 * Every path, variable, socket and bundle name that spells "corvi" derives it from here, so the
 * next rename is one file rather than a search across the tree. The directories are the XDG
 * ones the app has always used: configuration beside the other applications' under
 * `~/.config/corvi`, throwaway answers under `~/.cache/corvi`, runtime state under
 * `$XDG_STATE_HOME/corvi` (`~/.local/state/corvi`), and the installed application's own files
 * under `$XDG_DATA_HOME/corvi` (`~/.local/share/corvi`).
 */
import { homedir } from "node:os";
import { join } from "node:path";

/** The name as people read it, in titles and dialogs. */
export const PRODUCT = "Corvi";
/** The name as paths, variables, sockets and bundle ids spell it. */
export const ID = "corvi";
/** Every environment variable of ours begins here: `ENV_PREFIX + "CONFIG"`. */
export const ENV_PREFIX = "CORVI_";
/** One environment variable of ours by its suffix. */
export const env = (suffix: string): string => `${ENV_PREFIX}${suffix}`;

/** Where the config file lives — and, beside it, the fallback extensions directory. */
export const configDir = (): string => join(homedir(), ".config", ID);
/** Where the stale-while-revalidate cache keeps its persisted state. */
export const cacheDir = (): string => join(homedir(), ".cache", ID);
/** Where writable runtime state lives: built chunks and pages, logs, pid files. */
export const stateDir = (): string =>
  join(process.env.XDG_STATE_HOME ?? join(homedir(), ".local", "state"), ID);
/** Where an installed application's own files go. */
export const dataDir = (): string =>
  join(process.env.XDG_DATA_HOME ?? join(homedir(), ".local", "share"), ID);

/** What this machine keeps for each workspace it hosts (its feedback entries), one directory per
 * workspace id: `~/.local/share/corvi/workspaces`. `CORVI_WORKSPACES_DATA` names another one — a
 * test's own tree. Not a setting: the data belongs to the machine, not to a configured root. */
export const workspacesDataDir = (): string =>
  process.env[env("WORKSPACES_DATA")]?.trim() || join(dataDir(), "workspaces");

/** One directory per change, under the product's own home by default. */
export const defaultChangesRoot = (): string => join(homedir(), ID, "changes");
/** Completed changes: a setting of its own, not a child of the changes root. */
export const defaultArchiveRoot = (): string => join(homedir(), ID, "changes-archive");

/** Projects, one folder per workspace id and one per project in it. Beside the changes, since people open
 * these files themselves. `CORVI_PROJECTS` names another folder — a test's own tree. Not a setting. */
export const projectsRoot = (): string =>
  process.env[env("PROJECTS")]?.trim() || join(homedir(), ID, "projects");

/** Where a running server records itself for discovery: one JSON file per port, beside the
 * pid-files the desktop window writes (`<id>-app-<port>.pid`). The `*.json` suffix keeps it out
 * of `corvi stop`'s `corvi-app-*.pid` glob. */
export const instanceRecordPath = (port: number): string => join(stateDir(), `${ID}-app-${port}.json`);

/** macOS, where the native app and `open -a` live. */
export const isMac = process.platform === "darwin";

/** Linux. Anything else (Windows) is unsupported and gets neither platform's favours. */
export const isLinux = process.platform === "linux";

/** Whether a process with this pid is currently running. `process.kill(pid, 0)` sends no signal;
 * it throws `ESRCH` when the process is gone, `EPERM` when it exists but belongs to another user
 * (so `EPERM` still means alive). A pid that is not a positive integer is not a process. */
export const pidAlive = (pid: number): boolean => {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
};

/** The platform as one word, for whoever is told only once: the client reads it from
 * /api/workspaces and switches its key hints and shortcuts on it. */
export const platformName = isMac ? "mac" : isLinux ? "linux" : "other";
