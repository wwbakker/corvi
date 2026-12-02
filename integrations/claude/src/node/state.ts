/**
 * The files one Claude process's hooks and its reporter share: the last state written, a lock that
 * serializes writing it, and the reporter's pid file. They are keyed by the Corvi session and the
 * Claude process, so two Claude sessions in two panes, or one after another in the same pane,
 * never share a reporter.
 *
 * They live under Corvi's state directory (`$XDG_STATE_HOME/corvi`, the directory the app log is
 * in). The reporter removes its own files when its Claude process is gone, and sweeps what a
 * reporter that died without doing so left behind.
 */
import {
  linkSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { numbered, type ReportedState, type ResumeWatch, type StateChange } from "../agent-state.ts";
import { commandOf } from "./processes.ts";

/** Where the reporters keep their files: under Corvi's own state directory. */
export const reporterDir = (env: Record<string, string | undefined>): string =>
  join(env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "corvi", "claude-reporter");

/** One Claude process's files. */
export type ReporterFiles = {
  readonly state: string;
  readonly lock: string;
  readonly pid: string;
};

export const reporterFiles = (dir: string, sessionId: string, claudePid: number): ReporterFiles => {
  const key = `${sessionId.replace(/[^A-Za-z0-9_-]/g, "_")}-${claudePid}`;
  return { state: join(dir, `${key}.json`), lock: join(dir, `${key}.lock`), pid: join(dir, `${key}.pid`) };
};

/** What marks a reporter's command line, so a pid file is only trusted while its pid is one. */
const REPORTER_MARK = "reporter.ts";

const isStatus = (value: unknown): value is ReportedState["status"] =>
  value === "working" || value === "waiting" || value === "clear";

/** The last state written, or undefined when there is none (or it cannot be read). */
export const readState = (path: string): ReportedState | undefined => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null) return undefined;
  const { seq, status, message, blocked, sessionName, resumeWatch } = parsed as Record<string, unknown>;
  if (typeof seq !== "number" || !isStatus(status)) return undefined;
  const watch = resumeWatchOf(resumeWatch);
  return {
    seq,
    status,
    ...(typeof message === "string" ? { message } : {}),
    ...(blocked === true ? { blocked: true } : {}),
    ...(typeof sessionName === "string" ? { sessionName } : {}),
    ...(watch === undefined ? {} : { resumeWatch: watch }),
  };
};

const resumeWatchOf = (value: unknown): ResumeWatch | undefined => {
  if (typeof value !== "object" || value === null) return undefined;
  const { transcript, offset } = value as Record<string, unknown>;
  return typeof transcript === "string" && typeof offset === "number" && offset >= 0
    ? { transcript, offset }
    : undefined;
};

/** Write a state whole: to a temporary file beside it, then renamed over it, so the reporter never
 * reads half a write. */
const writeState = (path: string, state: ReportedState): void => {
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, JSON.stringify(state));
  renameSync(temporary, path);
};

const sleepSync = (ms: number): void => {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
};

/** A lock older than this was left by a writer that died holding it; a write takes milliseconds. */
const STALE_LOCK_MS = 2_000;

/** Run `work` holding the session's lock: an exclusively created file, waited for while another
 * writer holds it, and broken when it is older than any write takes. */
const withLock = <T>(lock: string, work: () => T): T => {
  const deadline = Date.now() + STALE_LOCK_MS * 2;
  for (;;) {
    try {
      writeFileSync(lock, String(process.pid), { flag: "wx" });
      break;
    } catch (error) {
      if ((error as { code?: unknown }).code !== "EEXIST") throw error;
      const age = (() => {
        try {
          return Date.now() - statSync(lock).mtimeMs;
        } catch {
          return 0;
        }
      })();
      if (age > STALE_LOCK_MS || Date.now() > deadline) rmSync(lock, { force: true });
      else sleepSync(5);
    }
  }
  try {
    return work();
  } finally {
    rmSync(lock, { force: true });
  }
};

/** Apply one change to the session's state under its lock: read the last state, number the
 * change after it, write it. Two hooks at once are serialized, so neither state is lost and each
 * gets its own `seq`. Answers the state written, or undefined when `change` changed nothing. */
export const updateState = (
  files: ReporterFiles,
  change: (previous: ReportedState | undefined) => StateChange | undefined,
  options: { readonly keepName: boolean } = { keepName: true },
): ReportedState | undefined => {
  mkdirSync(join(files.state, ".."), { recursive: true });
  return withLock(files.lock, () => {
    const previous = readState(files.state);
    const next = change(previous);
    if (next === undefined) return undefined;
    const state = numbered(next, previous, options);
    writeState(files.state, state);
    return state;
  });
};

/** Whether a process is alive. `EPERM` means it exists and is someone else's. */
export const isAlive = (pid: number): boolean => {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as { code?: unknown }).code === "EPERM";
  }
};

const readPid = (path: string): number | undefined => {
  try {
    const pid = Number(readFileSync(path, "utf8").trim());
    return Number.isInteger(pid) && pid > 0 ? pid : undefined;
  } catch {
    return undefined;
  }
};

/** Whether this pid file's holder is a reporter that is still running: alive, and still a
 * reporter — a pid file that survived a reboot may name a pid some other process now has. */
export const reporterRunning = (path: string): boolean => {
  const pid = readPid(path);
  return pid !== undefined && isAlive(pid) && (commandOf(pid)?.includes(REPORTER_MARK) ?? false);
};

/** Take the pid file for `pid`. The pid is written to a file of its own and then hard-linked into
 * place, which fails when the file exists: of two reporters started at once exactly one wins, and
 * nobody ever reads a pid file before its pid is in it. A file whose holder is no longer a running
 * reporter is taken over. */
export const claimPidFile = (path: string, pid: number): boolean => {
  mkdirSync(join(path, ".."), { recursive: true });
  const own = `${path}.${pid}.tmp`;
  writeFileSync(own, String(pid));
  try {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        linkSync(own, path);
        return true;
      } catch (error) {
        if ((error as { code?: unknown }).code !== "EEXIST") throw error;
        if (reporterRunning(path)) return false;
        rmSync(path, { force: true });
      }
    }
    return false;
  } finally {
    rmSync(own, { force: true });
  }
};

/** Remove this reporter's files, the pid file only while it is still this reporter's. */
export const releaseFiles = (files: ReporterFiles, pid: number): void => {
  if (readPid(files.pid) === pid) rmSync(files.pid, { force: true });
  rmSync(files.state, { force: true });
  rmSync(files.lock, { force: true });
};

/** Files older than this with no running reporter are a dead reporter's leftovers. Generous, so a
 * hook that has just written a state and is about to start its reporter is never swept. */
const LEFTOVER_MS = 60 * 60 * 1000;

/** Remove what reporters that died without cleaning up left in `dir` (a crash, a kill, a machine
 * that lost power): every session's files whose reporter is not running and that nothing has
 * touched for an hour. `own` is the calling reporter's files, never touched. */
export const sweepLeftovers = (dir: string, own: ReporterFiles, now: number = Date.now()): void => {
  let names: readonly string[];
  try {
    names = readdirSync(dir);
  } catch {
    return;
  }
  const keys = new Set(names.map((name) => name.replace(/\.(json|lock|pid)(\..*)?$/, "")));
  for (const key of keys) {
    const files: ReporterFiles = {
      state: join(dir, `${key}.json`),
      lock: join(dir, `${key}.lock`),
      pid: join(dir, `${key}.pid`),
    };
    if (files.state === own.state || reporterRunning(files.pid)) continue;
    const touched = names
      .filter((name) => name.startsWith(`${key}.`))
      .map((name) => {
        try {
          return statSync(join(dir, name)).mtimeMs;
        } catch {
          return now;
        }
      });
    if (touched.every((mtime) => now - mtime > LEFTOVER_MS)) {
      for (const name of names.filter((one) => one.startsWith(`${key}.`)))
        rmSync(join(dir, name), { force: true });
    }
  }
};
