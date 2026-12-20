/**
 * The processes the plugin reasons about: which process is the agent a hook runs for, and whether a
 * pid is still the reporter that wrote it. Where `/proc` exists (Linux) both are read from there:
 * no process is started, so a lookup does not fail when the machine is short of processes or
 * memory the way `ps` can. Elsewhere `ps` answers (the same columns on Linux and macOS).
 *
 * This file is duplicated byte for byte in the Claude and antigravity integrations
 * (`tests/integration/app/relayParity.test.ts` pins them equal): each is loaded outside Corvi's module graph.
 * Some exports are used only by Claude's `children.ts`.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { basename } from "node:path";

type ProcessRow = { readonly pid: number; readonly ppid: number; readonly name: string };

/** The shells (and wrappers) a hook can be run through. They are skipped on the way up to the
 * process that ran the hook: a shell that stays around must not be mistaken for the agent. */
const WRAPPERS: ReadonlySet<string> = new Set(["sh", "bash", "dash", "zsh", "ksh", "fish", "env", "timeout"]);

/** How many processes the walk up from a hook looks at: more than any known chain of wrappers. */
const MAX_STEPS = 8;

/** On a Linux desktop a process whose parent died is adopted by the user's `systemd --user`, not by
 * pid 1. */
const USER_INIT = "systemd";

/** What `ps` prints, asked twice (a busy machine can fail one call), or undefined when it fails:
 * also when the one process asked for is gone. */
export const ps = (args: readonly string[]): string | undefined => {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      return execFileSync("ps", [...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    } catch {
      // asked once more, then given up
    }
  }
  return undefined;
};

/** What macOS's `ps` prints for a process that has ended and is not reaped yet. */
const ENDED = "<defunct>";

/** The rows of a `ps` listing of `pid=,ppid=,comm=`. macOS's `ps` prints `(sh)` for a process whose
 * arguments it could not read, which is still `sh`; a process that has ended has no row, as one
 * that is gone has none. */
export const rowsOf = (text: string): readonly ProcessRow[] =>
  text.split("\n").flatMap((line) => {
    const match = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    if (match === null) return [];
    const command = (match[3] ?? "").trim();
    if (command === ENDED) return [];
    const name = basename(/^\((.+)\)$/.exec(command)?.[1] ?? command);
    return [{ pid: Number(match[1]), ppid: Number(match[2]), name }];
  });

/** Whether processes can be read from `/proc` (Linux). */
export const hasProc = (): boolean => existsSync("/proc/self/stat");

/** One process's row from `/proc/<pid>/stat`, or undefined when it is gone. The name sits in
 * parentheses and may itself hold spaces and parentheses, so the fields are read after the last
 * `)`: state, then the parent's pid. */
export const procRow = (pid: number): ProcessRow | undefined => {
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

/** One process's row: from `/proc`, else from `ps`. Undefined when the process is gone or the lookup failed. */
const rowOf = (pid: number): ProcessRow | undefined => {
  if (hasProc()) return procRow(pid);
  const text = ps(["-o", "pid=,ppid=,comm=", "-p", String(pid)]);
  return text === undefined ? undefined : rowsOf(text)[0];
};

/** The process a hook runs for: its nearest ancestor that is not a shell or a wrapper, starting at
 * the hook's parent. Undefined when a step cannot be looked up, when a few steps reach only
 * wrappers, and when the walk reaches what adopts orphans (the agent is gone). A guess would be
 * the wrong process: a hook keyed on a wrapper shell starts a reporter that clears the pane's status
 * as soon as that shell exits, and one keyed on init starts a reporter that outlives the agent. */
export const hookOwner = (parent: number): number | undefined => {
  let pid = parent;
  for (let step = 0; step < MAX_STEPS; step += 1) {
    if (pid <= 1) return undefined;
    const row = rowOf(pid);
    if (row === undefined || row.name === USER_INIT) return undefined;
    if (!WRAPPERS.has(row.name)) return pid;
    pid = row.ppid;
  }
  return undefined;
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
