/** Where the program that serves another machine's Corvi keeps its pairing, for the program itself and for
 * the Corvi of its own machine, which shows whom it serves. */
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const servingStateDir = (): string =>
  join(process.env.XDG_STATE_HOME ?? join(homedir(), ".local", "state"), "corvi-worker");

export const pairingFile = (stateDir: string): string => join(stateDir, "worker.json");

export type Pairing = {
  /** The server it runs sessions for. */
  readonly url: string;
  readonly token: string;
  readonly name?: string;
  /** What that server knows this machine by. */
  readonly id?: string;
};

/** The pairing, or undefined when there is none that can be read. */
export const readPairing = (stateDir: string = servingStateDir()): Pairing | undefined => {
  try {
    const read = JSON.parse(readFileSync(pairingFile(stateDir), "utf8")) as Partial<Pairing>;
    return typeof read.url === "string" && typeof read.token === "string" ? (read as Pairing) : undefined;
  } catch {
    return undefined;
  }
};
