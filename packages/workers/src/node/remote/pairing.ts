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

/** What runs as the service now, for the machine's own Corvi to tell that its program changed since. */
export type Running = {
  /** The program's own source file: another checkout's is another program. */
  readonly program: string;
  /** What it was when it started (`programBuildId`). */
  readonly build: string;
};

export const runningFile = (stateDir: string): string => join(stateDir, "running.json");

/** What the service said when it started, or undefined when nothing said so. */
export const readRunning = (stateDir: string = servingStateDir()): Running | undefined => {
  try {
    const read = JSON.parse(readFileSync(runningFile(stateDir), "utf8")) as Partial<Running>;
    return typeof read.program === "string" && typeof read.build === "string" ? (read as Running) : undefined;
  } catch {
    return undefined;
  }
};
