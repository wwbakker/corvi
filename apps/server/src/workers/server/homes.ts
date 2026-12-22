/**
 * Which changes have their checkouts on a worker of another machine, and reaching them there.
 *
 * A file of the server's state, read on every command and file request under a change's
 * directory. Only a change's clones are away: its own files (its record, its plan) stay the
 * server's, and a copy of them is given to the worker for its sessions to read (`./handover.ts`,
 * which writes this file).
 */
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";

import { stateDir } from "@corvi/configuration/node";
import { LOCAL_WORKER, type WorkerId } from "@corvi/contracts/runners";
import { workerFiles } from "@corvi/terminals/node/workers";
import type { RemoteExecResult } from "@corvi/workers/node/remote";

/** A change whose checkouts are on a worker of another machine. */
export type RemoteHome = {
  readonly worker: WorkerId;
  /** The change's directory here (where it really is), and there. */
  readonly serverDir: string;
  /** The change's directory here as the settings name it, when a link makes that another path. */
  readonly namedDir?: string;
  readonly remoteDir: string;
  /** The clones that are there, by their directory's name in the change's. */
  readonly clones: readonly string[];
  /** What `PLAN.md` was when it was sent, to tell which side changed it since. */
  readonly planSent?: string;
  /** The harnesses whose state is there with it (`./agentState.ts`), and for each the files both
   * machines may write, by their place in that state, as they were when last the same on both. */
  readonly agents?: Readonly<Record<string, { readonly followed: Readonly<Record<string, string>> }>>;
};

const homesFile = (): string => join(stateDir(), "worker-homes.json");

/** Every change that is away, by id, as the file has it now. */
export const readHomes = (): Record<string, RemoteHome> => {
  try {
    return JSON.parse(readFileSync(homesFile(), "utf8")) as Record<string, RemoteHome>;
  } catch {
    return {};
  }
};

let cached: { readonly at: number; readonly homes: Record<string, RemoteHome> } | undefined;

const homes = (): Record<string, RemoteHome> => {
  const at = existsSync(homesFile()) ? statSync(homesFile()).mtimeMs : 0;
  if (cached === undefined || cached.at !== at) cached = { at, homes: at === 0 ? {} : readHomes() };
  return cached.homes;
};

export const writeHomes = (next: Record<string, RemoteHome>): void => {
  writeFileSync(homesFile(), `${JSON.stringify(next, null, 2)}\n`);
  cached = undefined;
};

/** Where a change's checkouts are when that is not this machine. */
export const remoteHomeOf = (changeId: string): RemoteHome | undefined => homes()[changeId];

/** The worker a change's checkouts are on. */
export const homeWorkerOf = (changeId: string): WorkerId => remoteHomeOf(changeId)?.worker ?? LOCAL_WORKER;

const dirsOf = (home: RemoteHome): readonly string[] =>
  home.namedDir === undefined ? [home.serverDir] : [home.serverDir, home.namedDir];

/** `text` with the directory `from`, wherever it is named whole, as `to`: `/changes/fix` in
 * `/changes/fix/app`, in a `PATH` and at the end of a sentence, never in `/changes/fix-2`,
 * `/changes/fix.bak` or `/backup/changes/fix`. */
export const withDirectory = (text: string, from: string, to: string): string =>
  text.replace(
    new RegExp(
      `(?<!/[\\w.-]+(?::\\d+)?)${from.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?=$|[/:;,"'\`\\s=)\\]}<>|&*]|\\.(?:\\s|$))`,
      "g",
    ),
    () => to,
  );

/** `text` of this machine as the home's worker has it: the change's directory, under either of
 * its names here, is the worker's. */
export const onHomeWorker = (home: RemoteHome, text: string): string =>
  dirsOf(home).reduce((said, dir) => withDirectory(said, dir, home.remoteDir), text);

/** Text made here for a session of the change to read, as that session has to read it: every
 * session runs where the checkouts are, so a path into the change is the worker's while they are
 * away. Said as the text is handed over, not as it is made: opening a window may move them. */
export const asOnHome = (changeId: string, text: string): string => {
  const home = remoteHomeOf(changeId);
  return home === undefined ? text : onHomeWorker(home, text);
};

/** A place in a clone that is away. */
export type RemotePlace = {
  readonly changeId: string;
  readonly home: RemoteHome;
  /** The same place on the worker. */
  readonly path: string;
};

/** A path of this machine that is in a clone which is away, and the same place there. */
export const remotePlaceOf = (path: string | undefined): RemotePlace | undefined => {
  if (path === undefined) return undefined;
  for (const [changeId, home] of Object.entries(homes())) {
    for (const dir of dirsOf(home)) {
      const rel = relative(dir, path);
      if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) continue;
      if (!home.clones.includes(rel.split(sep)[0] ?? "")) continue;
      return { changeId, home, path: join(home.remoteDir, rel) };
    }
  }
  return undefined;
};

/** Run a command where the clone is, as it would have run here: paths of this machine in its
 * arguments are the worker's there, and the worker's in what it prints are this machine's here.
 * Throws when the worker cannot be reached. */
export const runOnHome = async (
  place: RemotePlace,
  command: readonly string[],
): Promise<{ readonly exitCode: number; readonly stdout: string; readonly stderr: string }> => {
  const { serverDir, remoteDir } = place.home;
  const [file, ...args] = command.map((word) => onHomeWorker(place.home, word));
  const ran = (await workerFiles(place.home.worker).call("exec", {
    file,
    args,
    cwd: place.path,
  })) as RemoteExecResult;
  const here = (text: string): string => withDirectory(text, remoteDir, serverDir);
  return {
    exitCode: ran.exitCode,
    stdout: here(Buffer.from(ran.stdout, "base64").toString("utf8")),
    stderr: here(ran.stderr),
  };
};

let bringer: ((changeId: string) => Promise<void>) | undefined;

/** Said once by what moves checkouts (`./handover.ts`), so that what removes a clone can ask for
 * it back without importing the change's own modules through it. */
export const setHomeBringer = (bring: (changeId: string) => Promise<void>): void => {
  bringer = bring;
};

/** Have a change's checkouts on this machine again (`bringHome` of `./handover.ts`). Fails when
 * nothing here can move them: a clone that is away is never treated as if it were here. */
export const bringHomeOf = (changeId: string): Promise<void> =>
  bringer === undefined
    ? Promise.reject(
        new Error("the change's checkouts are on a worker, and this process cannot bring them back"),
      )
    : bringer(changeId);
