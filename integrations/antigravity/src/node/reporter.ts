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
 * In a subagent's pane it also delivers the turns its hooks could not (`./turn-outbox.ts`): each
 * tick it sends the oldest turn waiting in the subagent's outbox, backing off while Corvi does not
 * answer, so a reply outlives a server that was briefly unreachable. On its way out it keeps
 * delivering them for a grace period (`relayGraceMs`), after its files are released.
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
  releaseFiles,
  reporterFiles,
  sweepLeftovers,
} from "./reporter-files.ts";
import { readState, reporterDir } from "./state.ts";
import { createOutboxDrain, outboxDir, relayGraceMs, retryDelayMs, sweepOutboxes } from "./turn-outbox.ts";

/** How often the reporter looks at the state file: a stat-sized read, so a quick tick is cheap
 * and a status reaches the window tab promptly. */
const TICK_MS = 250;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** The exit code `corvi` ends with when it refuses a call as wrongly made (an option it does not
 * know): `EXIT.usage` in apps/cli-and-mcp. */
const USAGE_EXIT = 2;

/** Why a `corvi status` call failed, and whether `corvi` refused it as wrongly made. */
type PublishFailure = { readonly detail: string; readonly usage: boolean };

type Published = Pick<ReportedState, "status" | "reason" | "message" | "sessionName">;

/** One `corvi status` call, awaited, so the next one starts only after this one landed. Answers
 * why it failed, or undefined when it landed. The caller tries a state that failed again after a
 * backoff: a `waiting` has no heartbeat to repeat it, and the server would never hear it. */
const publish = (state: Published): Promise<PublishFailure | undefined> =>
  new Promise((resolve) => {
    execFile("corvi", [...statusArgs(state)], { timeout: 10_000 }, (error, _stdout, stderr) => {
      resolve(
        error === null
          ? undefined
          : { detail: stderr.trim() || error.message, usage: error.code === USAGE_EXIT },
      );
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
  sweepOutboxes(dir);
  const subagentId = process.env.CORVI_SUBAGENT_ID?.trim();
  const outbox =
    subagentId === undefined || subagentId === ""
      ? undefined
      : createOutboxDrain(outboxDir(dir, subagentId), "antigravity reporter");
  const beat = heartbeatMs(process.env);
  const logged = publishLog();
  /** Publish a state and log how it went; answers whether Corvi took it. */
  const send = async (state: Published): Promise<boolean> => {
    let failure = await publish(state);
    // A `corvi` older than this plugin refuses `--reason` as a usage error; the wait itself still
    // has to land, so the same state goes again without saying why. Any other failure (no server)
    // keeps the reason, and the state is tried again whole after the backoff.
    if (failure?.usage === true && state.reason !== undefined) {
      const { reason: _reason, ...plain } = state;
      failure = await publish(plain);
    }
    logged(state.status, failure?.detail);
    return failure === undefined;
  };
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
  /** Failed publishes in a row, and when the next try is due: after a backoff, and never later
   * than the heartbeat would have published again. */
  let failures = 0;
  let retryAt = 0;
  let last: ReportedState["status"] | undefined;
  try {
    for (;;) {
      if (displacedNow()) break;
      const state = readState(files.state);
      if (state !== undefined && Date.now() >= retryAt && shouldPublish(state, memory, Date.now(), beat)) {
        if (await send(state)) {
          memory = { publishedSeq: state.seq, publishedAt: Date.now() };
          // What Corvi last heard: a `clear` it did not take still needs the one on the way out.
          last = state.status;
          failures = 0;
          retryAt = 0;
        } else {
          retryAt = Date.now() + Math.min(retryDelayMs(failures), beat > 0 ? beat : Number.POSITIVE_INFINITY);
          failures += 1;
        }
      }
      await outbox?.tick();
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
  // A reply still queued is the orchestrator's answer: try a while longer before giving up the
  // outbox to the next reporter in this pane. After the files are released, so a hook that queues
  // a turn meanwhile starts a reporter of its own rather than count on this one. A reporter that
  // stepped aside leaves the outbox to the one that took over.
  if (!displaced) await outbox?.drainUntil(Date.now() + relayGraceMs(process.env));
};

main().catch((error: unknown) => {
  logLine(`antigravity reporter: ${error instanceof Error ? error.message : String(error)}`);
});
