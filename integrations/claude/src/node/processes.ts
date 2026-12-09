/**
 * The processes the plugin reasons about: which process is the Claude a hook runs for, whether a
 * pid is still the reporter that wrote it, and which children Claude has. Where `/proc` exists
 * (Linux) everything is read from there: no process is started, so a lookup does not fail when the
 * machine is short of processes or memory the way `ps` can. Elsewhere `ps` answers (the same
 * columns on Linux and macOS).
 */
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename } from "node:path";

type ProcessRow = { readonly pid: number; readonly ppid: number; readonly name: string };

/** The shells (and wrappers) a hook can be run through. They are skipped on the way up to the
 * process that ran the hook: today Claude runs a hook through a shell that replaces itself, but a
 * shell that stays around must not be mistaken for Claude. */
const WRAPPERS: ReadonlySet<string> = new Set(["sh", "bash", "dash", "zsh", "ksh", "fish", "env", "timeout"]);

const ps = (args: readonly string[]): string | undefined => {
  try {
    return execFileSync("ps", [...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    return undefined;
  }
};

const rowsOf = (text: string): readonly ProcessRow[] =>
  text.split("\n").flatMap((line) => {
    const match = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    if (match === null) return [];
    return [{ pid: Number(match[1]), ppid: Number(match[2]), name: basename((match[3] ?? "").trim()) }];
  });

const hasProc = (): boolean => existsSync("/proc/self/stat");

/** One process's row from `/proc/<pid>/stat`, or undefined when it is gone. The name sits in
 * parentheses and may itself hold spaces and parentheses, so the fields are read after the last
 * `)`: state, then the parent's pid. */
const procRow = (pid: number): ProcessRow | undefined => {
  let stat: string;
  try {
    stat = readFileSync(`/proc/${pid}/stat`, "utf8");
  } catch {
    return undefined;
  }
  const open = stat.indexOf("(");
  const close = stat.lastIndexOf(")");
  if (open === -1 || close < open) return undefined;
  const ppid = Number(stat.slice(close + 2).split(" ")[1]);
  return Number.isInteger(ppid) ? { pid, ppid, name: stat.slice(open + 1, close) } : undefined;
};

/** One process's row: from `/proc`, else from `ps`, asked twice (a busy machine can fail one
 * call). Undefined when the process is gone or the lookup failed. */
const rowOf = (pid: number): ProcessRow | undefined => {
  if (hasProc()) return procRow(pid);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const text = ps(["-o", "pid=,ppid=,comm=", "-p", String(pid)]);
    if (text !== undefined) return rowsOf(text)[0];
  }
  return undefined;
};

/** The process a hook runs for: its nearest ancestor that is not a shell or a wrapper, starting at
 * the hook's parent and giving up after a few steps on the last pid it reached. Undefined when a
 * step cannot be looked up: a guess would be the wrapper shell, and a hook keyed on a shell starts
 * a reporter that clears the pane's status as soon as that shell exits. */
export const hookOwner = (parent: number): number | undefined => {
  let pid = parent;
  for (let step = 0; step < 4; step += 1) {
    const row = rowOf(pid);
    if (row === undefined) return undefined;
    if (!WRAPPERS.has(row.name) || row.ppid <= 1) return pid;
    pid = row.ppid;
  }
  return pid;
};

/** The pids whose parent is `pid`, or undefined when they cannot be listed. An empty listing from
 * a lookup that failed would read as "no children": as the baseline of a prompt, every child
 * already there would then look new. */
export const childrenOf = (pid: number): readonly number[] | undefined => {
  if (hasProc()) {
    let entries: readonly string[];
    try {
      entries = readdirSync("/proc");
    } catch {
      return undefined;
    }
    return entries.flatMap((entry) => {
      if (!/^\d+$/.test(entry)) return [];
      const row = procRow(Number(entry));
      return row?.ppid === pid ? [row.pid] : [];
    });
  }
  const text = ps(["-A", "-o", "pid=,ppid=,comm="]);
  return text === undefined
    ? undefined
    : rowsOf(text)
        .filter((row) => row.ppid === pid)
        .map((row) => row.pid);
};

/** A process's command line, or undefined when it cannot be read: the process is gone, or the
 * lookup failed. Where `/proc` exists (Linux) it is read from there — no process is started, so it
 * does not fail when the machine is short of processes or memory the way `ps` can. */
export const commandOf = (pid: number): string | undefined => {
  if (hasProc()) {
    try {
      const command = readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0").join(" ").trim();
      return command === "" ? undefined : command;
    } catch {
      return undefined;
    }
  }
  // `-ww`: never cut to the terminal's width, which could cut off the reporter's own file name.
  const command = (ps(["-ww", "-o", "command=", "-p", String(pid)]) ?? "").trim();
  return command === "" ? undefined : command;
};
