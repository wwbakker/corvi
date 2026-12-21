/**
 * The one command every hook in `plugin/hooks.json` runs (through `plugin/bin/hook`): it answers agy, turns the
 * event into the state it implies, writes that for the session's reporter, makes sure the reporter
 * is running, and — in a subagent's pane, when a turn has settled — relays the turn's answer to
 * Corvi. (Corvi's tools come from the plugin's MCP server, `plugin/mcp_config.json`, not from a hook.)
 *
 * It must never get in agy's way: it answers `{}` before anything else (agy reads the answer from
 * stdout, and `{}` changes nothing for these events), only reads and writes small files, starts the
 * reporter detached, and exits 0 whatever happens. Its own failures go to the Corvi log, not the
 * pane. agy runs hooks synchronously, so the one call it waits for — relaying a turn — is retried
 * only for as long as fits well inside the hook's own timeout (`relayBudgetMs`); a turn Corvi did
 * not take by then waits in the subagent's outbox for the reporter (`./turn-outbox.ts`).
 *
 * The agy process is the nearest ancestor that is not a shell (`hookOwner`). That pid keys the
 * reporter, which lives as long as it does. When it cannot be found the event is not reported.
 *
 *   plugin/bin/hook <HookEvent>   (hook input JSON on stdin)
 */
import { spawn } from "node:child_process";
import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { fileURLToPath } from "node:url";

import {
  conversationIdOf,
  isSessionConversation,
  firstSentence,
  isHookEvent,
  lastAnswerText,
  lastStepIndex,
  sessionTitle,
  stateAfter,
  stopEndOf,
  stoppedIdle,
  transcriptPathOf,
  turnArgs,
  turnKey,
  type HookEvent,
  type StateChange,
} from "../agent-state.ts";
import { logLine } from "./log.ts";
import { hookOwner } from "./processes.ts";
import { reporterFiles, reporterHolder, updateState } from "./reporter-files.ts";
import { reporterDir } from "./state.ts";
import { deliverTurn, outboxDir, relayBudgetMs, stopNonce } from "./turn-outbox.ts";

/** How much of a transcript's end is read for the last answer: enough for any one answer, and
 * never the whole of a long session. */
const TRANSCRIPT_TAIL_BYTES = 512 * 1024;

/** How much of a transcript's start is read for the title: the first request. */
const TRANSCRIPT_HEAD_BYTES = 256 * 1024;

const readStdin = async (): Promise<string> => {
  if (process.stdin.isTTY) return "";
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
};

const parse = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return {};
  }
};

/** Part of a file: its start (cut after the last whole line) or its end (cut at the first whole
 * line); undefined when it cannot be read. */
const slice = (path: string, bytes: number, from: "start" | "end"): string | undefined => {
  try {
    const fd = openSync(path, "r");
    try {
      const size = fstatSync(fd).size;
      const start = from === "start" ? 0 : Math.max(0, size - bytes);
      const buffer = Buffer.alloc(Math.min(bytes, size - start));
      readSync(fd, buffer, 0, buffer.length, start);
      if (from === "start") {
        if (buffer.length === size) return buffer.toString("utf8");
        const lastLine = buffer.lastIndexOf(0x0a);
        return lastLine === -1 ? "" : buffer.subarray(0, lastLine + 1).toString("utf8");
      }
      if (start === 0) return buffer.toString("utf8");
      const firstLine = buffer.indexOf(0x0a);
      return firstLine === -1 ? "" : buffer.subarray(firstLine + 1).toString("utf8");
    } finally {
      closeSync(fd);
    }
  } catch {
    return undefined;
  }
};

/** What a settled turn reads from the transcript: the title, and the answer whose first sentence
 * is the status message. */
const fromTranscript = (
  event: HookEvent,
  transcript: string | undefined,
  change: StateChange,
  answer: string,
): StateChange => {
  if (event !== "Stop" || transcript === undefined) return change;
  const head = slice(transcript, TRANSCRIPT_HEAD_BYTES, "start");
  const sessionName = head === undefined ? undefined : sessionTitle(head);
  const message = change.message ?? (answer === "" ? undefined : firstSentence(answer));
  return {
    ...change,
    ...(message === undefined || message === "" ? {} : { message }),
    ...(sessionName === undefined ? {} : { sessionName }),
  };
};

/** Start the session's reporter, detached, in this same runtime: it outlives this hook. */
const startReporter = (sessionId: string, agyPid: number): void => {
  const reporter = fileURLToPath(new URL("./reporter.ts", import.meta.url));
  const child = spawn(process.execPath, [...process.execArgv, reporter, sessionId, String(agyPid)], {
    detached: true,
    stdio: "ignore",
    env: process.env,
  });
  child.on("error", (error) => logLine(`antigravity hook: cannot start the reporter: ${error.message}`));
  child.unref();
};

/** Relay a subagent's settled turn (`deliverTurn`): written to the subagent's outbox first,
 * retried inside the hook's budget, and left there for the reporter when Corvi did not take it by
 * then. The orchestrator sees the subagent waiting meanwhile. */
const relayTurn = async (
  subagentId: string,
  turn: { readonly key: string; readonly args: readonly string[] },
  ensureReporter: () => void,
): Promise<void> => {
  const outbox = outboxDir(reporterDir(process.env), subagentId);
  const outcome = await deliverTurn(outbox, turn, relayBudgetMs(process.env));
  if (outcome.status === "delivered") return;
  if (outcome.status === "refused") {
    logLine(`antigravity hook: Corvi refused the turn: ${outcome.detail}`);
    return;
  }
  logLine(
    `antigravity hook: relaying the turn failed (${outcome.attempts} attempt(s)): ${outcome.detail}; queued for the reporter`,
  );
  ensureReporter();
};

const main = async (): Promise<void> => {
  // agy's answer first: whatever happens below, the hook has said "nothing to change".
  process.stdout.write("{}\n");
  const event = process.argv[2];
  const sessionId = process.env.CORVI_SESSION_ID;
  // Outside a Corvi terminal there is nothing to report to (`plugin/bin/hook` already stops there).
  if (!isHookEvent(event) || sessionId === undefined || sessionId === "") return;
  const input = parse(await readStdin());
  // One of agy's own subagents: its events are not the session's (its stop is not the turn's).
  if (!isSessionConversation(input)) return;
  const agyPid = hookOwner(process.ppid);
  const transcript = transcriptPathOf(input);
  const settled = event === "Stop" && stoppedIdle(input);
  const tail =
    settled && transcript !== undefined ? slice(transcript, TRANSCRIPT_TAIL_BYTES, "end") : undefined;
  const answer = tail === undefined ? "" : lastAnswerText(tail);

  const report = (pid: number): (() => void) => {
    const files = reporterFiles(reporterDir(process.env), sessionId, pid);
    updateState(
      files,
      () => {
        const change = stateAfter(event, input);
        return change === undefined ? undefined : fromTranscript(event, transcript, change, answer);
      },
      // A new conversation is a new session: the old name is not its name.
      { keepName: event !== "SessionStart" },
    );
    const ensure = (): void => {
      // Only when the reporter is known to be gone: a lookup that failed is not a dead reporter.
      if (reporterHolder(files.pid) === "stopped") startReporter(sessionId, pid);
    };
    ensure();
    return ensure;
  };
  const ensureReporter = agyPid === undefined ? () => undefined : report(agyPid);
  if (agyPid === undefined) {
    // Keyed on a guess, the state would go to a reporter for the wrong process (`hookOwner`): one
    // event unreported is the lesser harm. A turn to relay still goes (the next reporter in the
    // pane drains what it leaves).
    logLine(`antigravity hook: cannot find the agy process above ${process.ppid}; ${event} not reported`);
  }

  const subagentId = process.env.CORVI_SUBAGENT_ID?.trim();
  const conversationId = conversationIdOf(input);
  if (settled && subagentId !== undefined && subagentId !== "" && conversationId !== undefined) {
    const stepIndex = tail === undefined ? undefined : lastStepIndex(tail);
    // A turn the transcript does not name gets a key made up for this stop, so its retries and the
    // reporter's are recorded once.
    const end = stopEndOf(input);
    const named = {
      subagentId,
      conversationId,
      stepIndex,
      answer,
      nonce: stopNonce(),
      ...(end === undefined ? {} : { end }),
    };
    const key = turnKey(named);
    if (key !== undefined) await relayTurn(subagentId, { key, args: turnArgs(named) }, ensureReporter);
  }
};

main().catch((error: unknown) => {
  logLine(`antigravity hook: ${error instanceof Error ? error.message : String(error)}`);
});
