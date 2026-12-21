/**
 * The reporter for one Claude process: the one publisher of its status facts.
 *
 * A hook starts it (detached) when none is known to be running, and it lives as long as the Claude
 * process it reports for — or until another reporter owns its pid file, when it steps aside. Every
 * tick it reads the state the hooks last wrote and publishes it through the Corvi CLI (`corvi
 * status …`) when it is new, or again as the heartbeat while working. Publishing from one process,
 * one call at a time, is what keeps the order the hooks wrote: a `waiting` can never be overtaken
 * by an earlier `working`.
 *
 * While a turn is blocked on you (a permission prompt), it also watches for the turn going on: no
 * hook fires when a prompt is approved, only when the approved tool finishes, so a new child of the
 * Claude process — the command you approved — is what turns the state back to working.
 *
 * After a turn stops, it watches the transcript the same way: a finished background task or a
 * scheduled wake-up starts a new turn with no hook to say so, and the new turn's entry in the
 * transcript (`startsTurn`) is what turns the state back to working.
 *
 * In a subagent's pane it also delivers the turns its hooks could not (`./turn-outbox.ts`): each
 * tick it sends the oldest turn waiting in the subagent's outbox, backing off while Corvi does not
 * answer, so a reply outlives a server that was briefly unreachable. On its way out it keeps
 * delivering them for a grace period (`relayGraceMs`), after its files are released.
 *
 * It is never stopped from outside. When its Claude process is gone it publishes a last `clear`
 * (unless the session already said so), removes its files and exits. On start it sweeps the files
 * reporters that died without cleaning up left behind.
 *
 *   <runtime> reporter.ts <CORVI_SESSION_ID> <claude pid>
 */
import { execFile } from "node:child_process";

import { closeSync, fstatSync, openSync, readSync } from "node:fs";

import {
  heartbeatMs,
  resumedAfterPrompt,
  shouldPublish,
  startsTurn,
  statusArgs,
  type PublishedState,
  type ReportedState,
  type ReporterMemory,
} from "../agent-state.ts";
import { childrenOf } from "./children.ts";
import { logLine } from "./log.ts";
import {
  claimPidFile,
  isAlive,
  pidFileOwner,
  releaseFiles,
  reporterFiles,
  sweepLeftovers,
  updateState,
} from "./reporter-files.ts";
import { readState, reporterDir } from "./state.ts";
import { createOutboxDrain, outboxDir, relayGraceMs, retryDelayMs, sweepOutboxes } from "./turn-outbox.ts";

/** How often the reporter looks at the state file: a stat-sized read, so a quick tick is cheap
 * and a status reaches the window tab promptly. */
const TICK_MS = 250;

/** How often a turn blocked on a prompt is checked for having gone on: a process listing, so
 * slower than the tick, and still far quicker than the minute a power-off waits. */
const PROMPT_CHECK_MS = 1_000;

/** How often a stopped session's transcript is checked for a new turn: a stat, and a read of only
 * what was appended. */
const RESUME_CHECK_MS = 1_000;

/** The most of a transcript read in one check. Generous on purpose: a turn's opening entry is one
 * line however large (a big paste, a long task notification), and a line cut short cannot be
 * parsed. Only an appended run larger than this is read in parts. */
const RESUME_READ_BYTES = 16 * 1024 * 1024;

/** The whole lines appended to a file since `offset`, and the offset after them; undefined when it
 * cannot be read. A line still being written is left for the next check. */
const appendedLines = (
  path: string,
  offset: number,
): { readonly text: string; readonly next: number } | undefined => {
  try {
    const fd = openSync(path, "r");
    try {
      const size = fstatSync(fd).size;
      // A transcript that shrank was rewritten: what follows the old offset is not new.
      if (size <= offset) return { text: "", next: Math.min(offset, size) };
      const buffer = Buffer.alloc(Math.min(size - offset, RESUME_READ_BYTES));
      readSync(fd, buffer, 0, buffer.length, offset);
      const lastLine = buffer.lastIndexOf(0x0a);
      if (lastLine === -1) {
        // One line longer than a whole read: skip past it rather than read it again forever.
        return buffer.length === RESUME_READ_BYTES
          ? { text: "", next: offset + buffer.length }
          : { text: "", next: offset };
      }
      return { text: buffer.subarray(0, lastLine + 1).toString("utf8"), next: offset + lastLine + 1 };
    } finally {
      closeSync(fd);
    }
  } catch {
    return undefined;
  }
};

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** The exit code `corvi` gives a call it refuses as wrongly made: an unknown flag, for one. */
const USAGE_EXIT = 2;

/** Why a `corvi status` call failed, and whether `corvi` refused it as wrongly made. */
type PublishFailure = { readonly detail: string; readonly usage: boolean };

/** One `corvi status` call, awaited, so the next one starts only after this one landed. Answers
 * why it failed, or undefined when it landed. The caller tries a state that failed again after a
 * backoff: a `waiting` has no heartbeat to repeat it, and the server would never hear it. */
const publish = (state: PublishedState): Promise<PublishFailure | undefined> =>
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
        logLine(`claude reporter: status published again after ${streak.count} failed`);
      streak = undefined;
    } else if (streak?.detail === failure) {
      streak.count += 1;
    } else {
      logLine(`claude reporter: status ${status} failed: ${failure}`);
      streak = { detail: failure, count: (streak?.count ?? 0) + 1 };
    }
  };
};

const main = async (): Promise<void> => {
  const [sessionId, pidArgument] = process.argv.slice(2);
  const claudePid = Number(pidArgument);
  if (sessionId === undefined || sessionId === "" || !Number.isInteger(claudePid) || claudePid <= 0) {
    logLine("claude reporter: needs a Corvi session id and a Claude pid");
    return;
  }
  const dir = reporterDir(process.env);
  const files = reporterFiles(dir, sessionId, claudePid);
  if (!claimPidFile(files.pid, process.pid)) return;
  sweepLeftovers(dir, files);
  sweepOutboxes(dir);
  const subagentId = process.env.CORVI_SUBAGENT_ID?.trim();
  const outbox =
    subagentId === undefined || subagentId === ""
      ? undefined
      : createOutboxDrain(outboxDir(dir, subagentId), "claude reporter");
  const beat = heartbeatMs(process.env);
  const logged = publishLog();
  /** Publish a state and log how it went; answers whether Corvi took it. */
  const send = async (state: PublishedState): Promise<boolean> => {
    let failure = await publish(state);
    // A `corvi` older than this plugin refuses `--agent-session`, and an older one `--reason` too, as
    // a usage error; the state itself still has to land, so it goes again without them, the newest
    // first. Any other failure (no server) keeps both, and the state is tried again whole after the
    // backoff.
    const { agentSession, ...unnamed } = state;
    if (failure?.usage === true && agentSession !== undefined) failure = await publish(unnamed);
    if (failure?.usage === true && state.reason !== undefined) {
      const { reason: _reason, ...plain } = unnamed;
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
   * leaves one more reporter running for as long as Claude does. */
  const displacedNow = (): boolean => {
    if (displaced) return true;
    const owner = pidFileOwner(files.pid);
    if (owner === undefined || owner === process.pid) return false;
    logLine(
      `claude reporter: reporter ${owner} took over Claude ${claudePid}; this one (${process.pid}) exits`,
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
  /** The blocked state being watched, with Claude's children when the prompt opened: none when
   * they could not be listed, and then the state is not watched. */
  let prompt:
    | { readonly seq: number; readonly children: ReadonlySet<number> | undefined; checkedAt: number }
    | undefined;
  /** The stopped state being watched for a new turn, and how far its transcript has been read. */
  let resume: { readonly seq: number; offset: number; checkedAt: number } | undefined;
  try {
    for (;;) {
      if (displacedNow()) break;
      const state = readState(files.state);
      // A new blocked state is watched from before it is published: from the hook's baseline, or,
      // from a hook that could not list Claude's children, from this one's own listing, taken once.
      // A baseline listed later could already hold the approved command, so when that listing
      // fails too, this state is not watched: its `PostToolUse` says the turn went on.
      if (state?.blocked === true && prompt?.seq !== state.seq) {
        const children = state.childrenAtPrompt ?? childrenOf(claudePid);
        prompt = {
          seq: state.seq,
          children: children === undefined ? undefined : new Set(children),
          checkedAt: Date.now(),
        };
      }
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
      if (state?.blocked !== true || state.seq !== prompt?.seq) prompt = undefined;
      if (prompt?.children !== undefined && Date.now() - prompt.checkedAt >= PROMPT_CHECK_MS) {
        prompt.checkedAt = Date.now();
        // A listing that failed shows nothing new: the next check looks again.
        const children = childrenOf(claudePid) ?? [];
        if (resumedAfterPrompt(prompt.children, children)) {
          const blockedSeq = prompt.seq;
          // Only while nothing newer was written: a hook that spoke since knows better.
          updateState(files, (previous) =>
            previous?.seq === blockedSeq ? { status: "working" } : undefined,
          );
          prompt = undefined;
          continue;
        }
      }
      const watch = state?.resumeWatch;
      if (state === undefined || watch === undefined) resume = undefined;
      else if (resume?.seq !== state.seq) resume = { seq: state.seq, offset: watch.offset, checkedAt: 0 };
      if (state !== undefined && watch !== undefined && resume !== undefined) {
        if (Date.now() - resume.checkedAt >= RESUME_CHECK_MS) {
          resume.checkedAt = Date.now();
          const appended = appendedLines(watch.transcript, resume.offset);
          if (appended !== undefined) {
            resume.offset = appended.next;
            if (startsTurn(appended.text)) {
              const stoppedSeq = resume.seq;
              // Only while nothing newer was written: a hook that spoke since knows better.
              updateState(files, (previous) =>
                previous?.seq === stoppedSeq ? { status: "working" } : undefined,
              );
              resume = undefined;
              continue;
            }
          }
        }
      }
      await outbox?.tick();
      // Checked after the publish, so the last state a dying session wrote (its `SessionEnd`)
      // still goes out first.
      if (!isAlive(claudePid)) break;
      await sleep(TICK_MS);
    }
    // A Claude that ended without its `SessionEnd` (a crash, a kill) leaves the pane a plain shell
    // again: say so rather than leave its last status standing.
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
  logLine(`claude reporter: ${error instanceof Error ? error.message : String(error)}`);
});
