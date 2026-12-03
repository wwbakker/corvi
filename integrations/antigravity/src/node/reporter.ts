/**
 * The reporter for one agy process: the one publisher of its status facts.
 *
 * A hook starts it (detached) when none is running, and it lives exactly as long as the agy process
 * it reports for. Every tick it reads the state the hooks last wrote and publishes it through the
 * Corvi CLI (`corvi status …`) when it is new, or again as the heartbeat while working. Publishing
 * from one process, one call at a time, is what keeps the order the hooks wrote: a `waiting` can
 * never be overtaken by an earlier `working`.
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

/** One `corvi status` call, awaited, so the next one starts only after this one landed. A failure
 * is logged, not retried: the heartbeat repeats a `working`, and the next state replaces the rest. */
const publish = (state: Pick<ReportedState, "status" | "message" | "sessionName">): Promise<void> =>
  new Promise((resolve) => {
    execFile("corvi", [...statusArgs(state)], { timeout: 10_000 }, (error, _stdout, stderr) => {
      if (error !== null) {
        const detail = stderr.trim() || error.message;
        logLine(`antigravity reporter: status ${state.status} failed: ${detail}`);
      }
      resolve();
    });
  });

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
  let memory: ReporterMemory = { publishedSeq: 0, publishedAt: 0 };
  let last: ReportedState["status"] | undefined;
  try {
    for (;;) {
      const state = readState(files.state);
      if (state !== undefined && shouldPublish(state, memory, Date.now(), beat)) {
        await publish(state);
        memory = { publishedSeq: state.seq, publishedAt: Date.now() };
        last = state.status;
      }
      // Checked after the publish, so the last state a session wrote still goes out first.
      if (!isAlive(agyPid)) break;
      await sleep(TICK_MS);
    }
    // agy has no hook for its own exit: an ended session leaves the pane a plain shell again, so
    // say so rather than leave its last status standing.
    if (last !== undefined && last !== "clear") await publish({ status: "clear" });
  } finally {
    releaseFiles(files, process.pid);
  }
};

main().catch((error: unknown) => {
  logLine(`antigravity reporter: ${error instanceof Error ? error.message : String(error)}`);
});
