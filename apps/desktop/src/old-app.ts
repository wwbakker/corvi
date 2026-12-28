/**
 * The Corvi of before, whose window was Electron, when it updates itself to this one. Its **Restart now** starts Electron
 * again, which the update took away: it would quit and stay away. So the installer leaves a small process behind that waits
 * for it to end, and then opens the new window.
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

/** The first of the processes above `pid` that is Electron: the app, which started the server that runs the update. */
export const electronAbove = (all: readonly Process[], pid: number): number | undefined => {
  const byPid = new Map(all.map((process) => [process.pid, process]));
  let found: number | undefined;
  for (
    let at = byPid.get(pid), steps = 0;
    at !== undefined && steps < 100;
    at = byPid.get(at.parent), steps++
  )
    if (/electron|\.app\/Contents\/MacOS\//i.test(at.command)) found = at.pid;
  return found;
};

/** The app that asked for this install, when it is one of before. The server of this one says which window it is of. */
export const oldApp = async (): Promise<number | undefined> => {
  if (process.env.CORVI_APP_KIND !== "app" || (process.env.CORVI_WINDOW ?? "") !== "") return undefined;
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
