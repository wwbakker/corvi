/**
 * The Corvi of before, whose window was Electron, when it updates itself to this one on macOS. Its **Restart now** starts
 * the app again with a program of Electron's from the bundle, which the update replaced: it would quit and stay away. So the
 * installer leaves a small process behind that waits for it to end, and then opens the new window. On Linux it starts
 * Corvi's launcher, which is the new one by then; one from before 5 December 2026 stays away there, and is opened by hand.
 */
import { spawn } from "node:child_process";

import { sh } from "./exec.ts";

export type Process = { readonly pid: number; readonly parent: number; readonly command: string };

/** What `ps -axo pid=,ppid=,command=` says. */
export const processesIn = (listed: string): readonly Process[] =>
  listed.split("\n").flatMap((line) => {
    const found = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    return found === null
      ? []
      : [{ pid: Number(found[1]), parent: Number(found[2]), command: found[3] ?? "" }];
  });

const OLD_SERVER = "apps/server/src/server.ts";

/**
 * The app of before that `pid` runs for, if it does: the topmost Electron above it, when the server between them is the one in
 * TypeScript. That server hides its `CORVI_` variables from what it starts, so its command line is what gives it away.
 */
export const electronAbove = (all: readonly Process[], pid: number): number | undefined => {
  const byPid = new Map(all.map((process) => [process.pid, process]));
  let found: number | undefined;
  let isOld = false;
  for (
    let at = byPid.get(pid), steps = 0;
    at !== undefined && steps < 100;
    at = byPid.get(at.parent), steps++
  ) {
    if (at.command.includes(OLD_SERVER)) isOld = true;
    else if (isOld && /electron|\.app\/Contents\/MacOS\//i.test(at.command)) found = at.pid;
  }
  return found;
};

/** The app of before that asked for this install, when one did. */
export const oldApp = async (): Promise<number | undefined> => {
  const listed = await sh(["ps", "-axo", "pid=,ppid=,command="]);
  return listed.code === 0 ? electronAbove(processesIn(listed.stdout), process.pid) : undefined;
};

/** Run `command` once `pid` ended. In a session of its own: the old app ends everything that its server started. */
export const openAfter = (pid: number, command: readonly string[]): void => {
  const script = 'pid=$1; shift; while kill -0 "$pid" 2>/dev/null; do sleep 0.3; done; exec "$@"';
  // What the old app told its server is nothing for the new one.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !/^(CORVI_|ELECTRON_)/.test(name)),
  );
  spawn("/bin/sh", ["-c", script, "corvi", String(pid), ...command], {
    detached: true,
    stdio: "ignore",
    env,
  }).unref();
};
