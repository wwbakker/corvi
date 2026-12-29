/** What Corvi is called on this computer, and where an installed one is. */
import { homedir } from "node:os";
import { join } from "node:path";

/** The name people see. */
export const PRODUCT = "Corvi";
/** The name as paths and bundle ids spell it. */
export const ID = "corvi";

export const isMac = process.platform === "darwin";
export const isLinux = process.platform === "linux";

/** Where Corvi keeps what it writes while it runs, such as its log. */
export const stateDir = (): string =>
  join(process.env.XDG_STATE_HOME ?? join(homedir(), ".local", "state"), ID);
/** Where an installed Corvi is on Linux. */
export const dataDir = (): string =>
  join(process.env.XDG_DATA_HOME ?? join(homedir(), ".local", "share"), ID);
