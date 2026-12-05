/**
 * The processes the plugin reasons about, read from `ps` (the same columns on Linux and macOS):
 * which process is the Claude a hook runs for, whether a pid is still the reporter that wrote it,
 * and which children Claude has. A pid's command line is read from `/proc` where it exists.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { basename } from "node:path";

type ProcessRow = { readonly pid: number; readonly ppid: number; readonly name: string };

/** The shells (and wrappers) a hook can be run through. They are skipped on the way up to the
 * process that ran the hook: today Claude runs a hook through a shell that replaces itself, but a
 * shell that stays around must not be mistaken for Claude. */
const WRAPPERS: ReadonlySet<string> = new Set(["sh", "bash", "dash", "zsh", "ksh", "fish", "env", "timeout"]);

const ps = (args: readonly string[]): string => {
  try {
    return execFileSync("ps", [...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    return "";
  }
};

const rowsOf = (text: string): readonly ProcessRow[] =>
  text.split("\n").flatMap((line) => {
    const match = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    if (match === null) return [];
    return [{ pid: Number(match[1]), ppid: Number(match[2]), name: basename((match[3] ?? "").trim()) }];
  });

/** The process a hook runs for: its nearest ancestor that is not a shell or a wrapper. Starts at
 * the hook's parent and gives up after a few steps, answering the last pid it reached. */
export const hookOwner = (parent: number): number => {
  let pid = parent;
  for (let step = 0; step < 4; step += 1) {
    const row = rowsOf(ps(["-o", "pid=,ppid=,comm=", "-p", String(pid)]))[0];
    if (row === undefined || !WRAPPERS.has(row.name) || row.ppid <= 1) return pid;
    pid = row.ppid;
  }
  return pid;
};

/** The pids whose parent is `pid`. */
export const childrenOf = (pid: number): readonly number[] =>
  rowsOf(ps(["-A", "-o", "pid=,ppid=,comm="]))
    .filter((row) => row.ppid === pid)
    .map((row) => row.pid);

/** A process's command line, or undefined when it cannot be read: the process is gone, or the
 * lookup failed. Where `/proc` exists (Linux) it is read from there — no process is started, so it
 * does not fail when the machine is short of processes or memory the way `ps` can. */
export const commandOf = (pid: number): string | undefined => {
  if (existsSync("/proc/self/cmdline")) {
    try {
      const command = readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0").join(" ").trim();
      return command === "" ? undefined : command;
    } catch {
      return undefined;
    }
  }
  // `-ww`: never cut to the terminal's width, which could cut off the reporter's own file name.
  const command = ps(["-ww", "-o", "command=", "-p", String(pid)]).trim();
  return command === "" ? undefined : command;
};
