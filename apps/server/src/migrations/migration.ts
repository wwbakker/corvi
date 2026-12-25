/** One conversion of what an earlier Corvi left on this machine, done once at server start. The rules
 * for writing one are in this application's `AGENTS.md`. */
import type { ConfigFile } from "@corvi/configuration/config";
import type { RootPair } from "@corvi/changes/node";

/** Where the data a migration may convert is. */
export type Places = {
  /** The folder of the config file, with the workspaces' own folders in `workspaces/`. */
  readonly configDir: string;
  /** Every scope's changes root and archive. */
  readonly changeRoots: readonly RootPair[];
  /** What this machine keeps per workspace (feedback entries). */
  readonly workspacesDataDir: string;
  /** What the server keeps between its runs (the list of windows). */
  readonly stateDir: string;
};

export type Migration = {
  /** `<date>-<name>`, also the file's name. Recorded in the config file, so it never changes. */
  readonly id: string;
  /** Convert what is on disk, and answer the config file as it is to be written. Throws when it
   * could not be done and is worth trying again; safe to run a second time. `report` says what has no
   * equal and was left as it is, for the Events page: a title and a sentence of detail. */
  readonly run: (
    config: ConfigFile,
    places: Places,
    report: (title: string, detail: string) => void,
  ) => ConfigFile;
};
