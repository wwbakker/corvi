/** What Corvi is called on this computer, and where an installed one is. */
import { homedir } from "node:os";
import { join } from "node:path";

/** The name people see. */
export const PRODUCT = "Corvi";
/** The name as paths and bundle ids spell it. */
export const ID = "corvi";

export const isMac = process.platform === "darwin";
export const isLinux = process.platform === "linux";
export const isWindows = process.platform === "win32";

/** The user's home, as shells and tests set it: `HOME` first on every system. */
export const homeDirectory = (env: NodeJS.ProcessEnv = process.env): string =>
  env.HOME || env.USERPROFILE || homedir();

const localAppData = (env: NodeJS.ProcessEnv = process.env): string =>
  env.LOCALAPPDATA || join(homeDirectory(env), "AppData", "Local");

const appData = (env: NodeJS.ProcessEnv = process.env): string =>
  env.APPDATA || join(homeDirectory(env), "AppData", "Roaming");

/** Where Corvi keeps what it writes while it runs, such as its log. */
export const stateDir = (): string =>
  isWindows
    ? process.env.XDG_STATE_HOME
      ? join(process.env.XDG_STATE_HOME, ID)
      : join(localAppData(), ID, "state")
    : join(process.env.XDG_STATE_HOME ?? join(homeDirectory(), ".local", "state"), ID);
/** Where an installed Corvi is on Linux and Windows. */
export const dataDir = (): string =>
  isWindows
    ? join(process.env.XDG_DATA_HOME ?? localAppData(), ID)
    : join(process.env.XDG_DATA_HOME ?? join(homeDirectory(), ".local", "share"), ID);
/** Where Corvi's config file is. */
export const configDir = (): string =>
  isWindows
    ? join(process.env.XDG_CONFIG_HOME ?? appData(), ID)
    : join(process.env.XDG_CONFIG_HOME ?? join(homeDirectory(), ".config"), ID);
