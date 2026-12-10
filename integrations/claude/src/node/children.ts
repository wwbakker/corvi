/**
 * Claude's children, which tell an approved command from a prompt still waiting. Apart from
 * `./processes.ts`, whose lookups it uses, because that file is pinned equal to antigravity's, which
 * has no use for children.
 */
import { readdirSync } from "node:fs";

import { hasProc, procRow, ps, rowsOf } from "./processes.ts";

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
