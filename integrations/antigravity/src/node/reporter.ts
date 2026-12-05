/**
 * The reporter for one agy process: the one publisher of its status facts.
 *
 * A hook starts it (detached) when none is known to be running, and it lives as long as the agy
 * process it reports for — or until another reporter owns its pid file, when it steps aside. Every
 * tick it reads the state the hooks last wrote and publishes it through the Corvi CLI (`corvi
 * status …`) when it is new, or again as the heartbeat while working. Publishing from one process,
 * one call at a time, is what keeps the order the hooks wrote: a `waiting` can never be overtaken
 * by an earlier `working`.
 *
 * It is never stopped from outside. When its agy process is gone it publishes a last `clear`,
 * removes its files and exits. On start it sweeps the files reporters that died without cleaning
 * up left behind.
 *
 *   <runtime> reporter.ts <CORVI_SESSION_ID> <agy pid>
 */
import { execFile } from "node:child_process";

import {
  heartbeatMs,
  shouldPublish,
  statusArgs,
  type ReportedState,
  type ReporterMemory,
} from "../agent-state.ts";
import { logLine } from "./log.ts";
import {
  claimPidFile,
  isAlive,
  pidFileOwner,
  readState,
  releaseFiles,
  reporterDir,
  reporterFiles,
  sweepLeftovers,
} from "./state.ts";

/** How often the reporter looks at the state file: a stat-sized read, so a quick tick is cheap
 * and a status reaches the window tab promptly. */
const TICK_MS = 250;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** One `corvi status` call, awaited, so the next one starts only after this one landed. Answers
 * why it failed, or undefined when it landed. A failure is not retried: the heartbeat repeats a
 * `working`, and the next state replaces the rest. */
const publish = (
  state: Pick<ReportedState, "status" | "message" | "sessionName">,
): Promise<string | undefined> =>
  new Promise((resolve) => {
    execFile("corvi", [...statusArgs(state)], { timeout: 10_000 }, (error, _stdout, stderr) => {
      resolve(error === null ? undefined : stderr.trim() || error.message);
    });
  });

/** Log a run of failed publishes once: its first failure (and a failure for a new reason), then
 * one line when a publish lands again. While no Corvi server answers, the heartbeat fails every
 * beat, and a line for each would bury the log. */
const publishLog = (): ((status: ReportedState["status"], failure: string | undefined) => void) => {
  let streak: { readonly detail: string; count: number } | undefined;
  return (status, failure) => {
    if (failure === undefined) {
      if (streak !== undefined)
        logLine(`antigravity reporter: status published again after ${streak.count} failed`);
      streak = undefined;
    } else if (streak?.detail === failure) {
      streak.count += 1;
    } else {
      logLine(`antigravity reporter: status ${status} failed: ${failure}`);
      streak = { detail: failure, count: (streak?.count ?? 0) + 1 };
    }
  };
};

const main = async (): Promise<void> => {
  const [sessionId, pidArgument] = process.argv.slice(2);
  const agyPid = Number(pidArgument);
  if (sessionId === undefined || sessionId === "" || !Number.isInteger(agyPid) || agyPid <= 0) {
    logLine("antigravity reporter: needs a Corvi session id and an agy pid");
    return;
  }
  const dir = reporterDir(process.env);
  const files = reporterFiles(dir, sessionId, agyPid);
  if (!claimPidFile(files.pid, process.pid)) return;
  sweepLeftovers(dir, files);
  const beat = heartbeatMs(process.env);
  const logged = publishLog();
  const send = async (state: Pick<ReportedState, "status" | "message" | "sessionName">): Promise<void> =>
    logged(state.status, await publish(state));
  /** Set when another reporter has taken the pid file: the files are that reporter's from then on. */
  let displaced = false;
  /** Whether another reporter has taken the pid file: a reporter started beside this one (a
   * takeover that wrongly judged it dead, or a race of two newcomers). This one then steps aside,
   * publishing nothing more and leaving the files to it. Without this, every wrongful takeover
   * leaves one more reporter running for as long as agy does. */
  const displacedNow = (): boolean => {
    if (displaced) return true;
    const owner = pidFileOwner(files.pid);
    if (owner === undefined || owner === process.pid) return false;
    logLine(
      `antigravity reporter: reporter ${owner} took over agy ${agyPid}; this one (${process.pid}) exits`,
    );
    displaced = true;
    return true;
  };
  let memory: ReporterMemory = { publishedSeq: 0, publishedAt: 0 };
  let last: ReportedState["status"] | undefined;
  try {
    for (;;) {
      if (displacedNow()) break;
      const state = readState(files.state);
      if (state !== undefined && shouldPublish(state, memory, Date.now(), beat)) {
        await send(state);
        memory = { publishedSeq: state.seq, publishedAt: Date.now() };
        last = state.status;
      }
      // Checked after the publish, so the last state a session wrote still goes out first.
      if (!isAlive(agyPid)) break;
      await sleep(TICK_MS);
    }
    // agy has no hook for its own exit: an ended session leaves the pane a plain shell again, so
    // say so rather than leave its last status standing.
    // Looked at again: another reporter may have taken over during the last publish.
    if (!displacedNow() && last !== undefined && last !== "clear") await send({ status: "clear" });
  } finally {
    if (!displaced) releaseFiles(files, process.pid);
  }
};

main().catch((error: unknown) => {
  logLine(`antigravity reporter: ${error instanceof Error ? error.message : String(error)}`);
});
