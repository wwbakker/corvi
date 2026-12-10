/**
 * The one command every hook in `hooks/hooks.json` runs (through `bin/hook`): it turns a Claude
 * Code hook event into the state the event implies, writes it for the session's reporter, makes
 * sure that reporter is running, and — in a subagent's pane, when a turn has settled — relays the
 * turn's answer to Corvi (`corvi subagent turn`). (Corvi's tools and their guidance come from the
 * plugin's MCP server, `.mcp.json`, not from a hook.)
 *
 * It must never get in Claude's way: it reads and writes small files, starts the reporter
 * detached, retries the relay for at most `relayBudgetMs` (then leaves the turn in the subagent's
 * outbox for the reporter to deliver, `./turn-outbox.ts`), and exits 0 whatever happens. Its own
 * failures go to the Corvi log, not the pane.
 *
 * The Claude process is the nearest ancestor that is not a shell (`hookOwner`): Claude runs the
 * hook through a shell, and `bin/hook` replaces its own with this runtime. That pid keys the
 * reporter, which lives as long as it does. When it cannot be found the event is not reported.
 *
 *   bin/hook <HookEvent>   (hook input JSON on stdin)
 */
import { spawn } from "node:child_process";
import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { fileURLToPath } from "node:url";

import {
  afterLastAssistant,
  agentSessionOf,
  firstSentence,
  isHookEvent,
  lastAssistantText,
  sessionTitle,
  settledTurn,
  stateAfter,
  turnArgs,
  type HookEvent,
  type SettledTurn,
  type StateChange,
} from "../agent-state.ts";
import { childrenOf } from "./children.ts";
import { logLine } from "./log.ts";
import { hookOwner } from "./processes.ts";
import { reporterDir, reporterFiles, reporterHolder, updateState } from "./state.ts";
import { deliverTurn, outboxDir, relayBudgetMs, stopNonce } from "./turn-outbox.ts";

/** How much of a transcript's end is read for the last answer and the title: enough for any one
 * message, and never the whole of a long session. */
const TRANSCRIPT_TAIL_BYTES = 512 * 1024;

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

/** The end of a file, cut at the first whole line, with the byte offset it starts at; undefined
 * when it cannot be read. */
type TranscriptTail = { readonly text: string; readonly start: number };

const tail = (path: string, bytes: number): TranscriptTail | undefined => {
  try {
    const fd = openSync(path, "r");
    try {
      const size = fstatSync(fd).size;
      const from = Math.max(0, size - bytes);
      const buffer = Buffer.alloc(size - from);
      readSync(fd, buffer, 0, buffer.length, from);
      if (from === 0) return { text: buffer.toString("utf8"), start: 0 };
      const firstLine = buffer.indexOf(0x0a);
      return firstLine === -1
        ? { text: "", start: size }
        : { text: buffer.subarray(firstLine + 1).toString("utf8"), start: from + firstLine + 1 };
    } finally {
      closeSync(fd);
    }
  } catch {
    return undefined;
  }
};

const transcriptPathOf = (input: unknown): string | undefined => {
  const path = (input as { transcript_path?: unknown } | null)?.transcript_path;
  return typeof path === "string" && path !== "" ? path : undefined;
};

/** What an event needs from the transcript, read once: the title once a turn has settled or a
 * session is resumed, the answer for a `Stop` whose input did not carry it, and — for a turn that
 * ended waiting — where to watch for it going on without a hook (a finished background task or a
 * scheduled wake-up starts a turn, and no hook says so): from just after the turn's last answer,
 * so a new turn written before this hook read the file still counts. */
const fromTranscript = (
  event: HookEvent,
  input: unknown,
  change: StateChange,
  transcriptTail: () => TranscriptTail | undefined,
): StateChange => {
  const named = event === "Stop" || event === "SessionStart";
  const watched = (event === "Stop" || event === "StopFailure") && change.status === "waiting";
  if (!named && !watched) return change;
  const transcript = transcriptPathOf(input);
  if (transcript === undefined) return change;
  const end = transcriptTail();
  const text = end?.text ?? "";
  const sessionName = named ? sessionTitle(text) : undefined;
  const message =
    event === "Stop" && change.message === undefined
      ? firstSentence(lastAssistantText(text))
      : change.message;
  const answered = end === undefined ? undefined : afterLastAssistant(end.text);
  const resumeWatch =
    !watched || end === undefined
      ? undefined
      : { transcript, offset: end.start + (answered ?? Buffer.byteLength(end.text)) };
  return {
    ...change,
    ...(message === undefined || message === "" ? {} : { message }),
    ...(sessionName === undefined ? {} : { sessionName }),
    ...(resumeWatch === undefined ? {} : { resumeWatch }),
  };
};

/** Relay a subagent's settled turn, so the reply is recorded before Claude reads its next input
 * (`deliverTurn`): written to the subagent's outbox first, retried inside the hook's budget, and
 * left there for the reporter when Corvi did not take it by then. The orchestrator sees the
 * subagent waiting meanwhile. */
const relayTurn = async (
  subagentId: string,
  turn: SettledTurn & { readonly key: string },
  ensureReporter: () => void,
): Promise<void> => {
  const outbox = outboxDir(reporterDir(process.env), subagentId);
  const outcome = await deliverTurn(
    outbox,
    { key: turn.key, args: turnArgs(subagentId, turn) },
    relayBudgetMs(process.env),
  );
  if (outcome.status === "delivered") return;
  if (outcome.status === "refused") {
    logLine(`claude hook: Corvi refused the turn: ${outcome.detail}`);
    return;
  }
  logLine(
    `claude hook: relaying the turn failed (${outcome.attempts} attempt(s)): ${outcome.detail}; queued for the reporter`,
  );
  ensureReporter();
};

/** Start the session's reporter, detached, in this same runtime: it outlives this hook. */
const startReporter = (sessionId: string, claudePid: number): void => {
  const reporter = fileURLToPath(new URL("./reporter.ts", import.meta.url));
  const child = spawn(process.execPath, [...process.execArgv, reporter, sessionId, String(claudePid)], {
    detached: true,
    stdio: "ignore",
    env: process.env,
  });
  child.on("error", (error) => logLine(`claude hook: cannot start the reporter: ${error.message}`));
  child.unref();
};

/** Write the state an event implies for the reporter of `claudePid`, and start that reporter when
 * none is running. Answers how to start it again later (a turn queued for it to deliver). */
const reportState = (
  event: HookEvent,
  input: unknown,
  sessionId: string,
  claudePid: number,
  readTail: () => TranscriptTail | undefined,
): (() => void) => {
  const files = reporterFiles(reporterDir(process.env), sessionId, claudePid);
  updateState(
    files,
    (previous) => {
      const after = stateAfter(event, input, previous);
      if (after === undefined) return undefined;
      const agentSession = agentSessionOf(input);
      const change = agentSession === undefined ? after : { ...after, agentSession };
      // Blocked on you: Claude's children now are the baseline the reporter tells the approved
      // command from, taken here rather than once the reporter has published the prompt.
      const children = change.blocked === true ? childrenOf(claudePid) : undefined;
      return fromTranscript(
        event,
        input,
        children === undefined ? change : { ...change, childrenAtPrompt: children },
        readTail,
      );
    },
    // A session that starts or ends is a new one: the old name is not its name.
    { keepName: event !== "SessionStart" && event !== "SessionEnd" },
  );
  const ensureReporter = (): void => {
    // Only when the reporter is known to be gone: a lookup that failed is not a dead reporter.
    if (reporterHolder(files.pid) === "stopped") startReporter(sessionId, claudePid);
  };
  ensureReporter();
  return ensureReporter;
};

const main = async (): Promise<void> => {
  const event = process.argv[2];
  const sessionId = process.env.CORVI_SESSION_ID;
  // Outside a Corvi terminal there is nothing to report to (`bin/hook` already stops there).
  if (!isHookEvent(event) || sessionId === undefined || sessionId === "") return;
  const input = parse(await readStdin());
  const claudePid = hookOwner(process.ppid);
  // The transcript's tail, read at most once: a stop needs it for its state and for the relay.
  let transcriptTail: { readonly value: TranscriptTail | undefined } | undefined;
  const readTail = (): TranscriptTail | undefined => {
    if (transcriptTail === undefined) {
      const path = transcriptPathOf(input);
      transcriptTail = { value: path === undefined ? undefined : tail(path, TRANSCRIPT_TAIL_BYTES) };
    }
    return transcriptTail.value;
  };
  const ensureReporter =
    claudePid === undefined ? () => undefined : reportState(event, input, sessionId, claudePid, readTail);
  if (claudePid === undefined) {
    // Keyed on a guess (the wrapper shell), the state would go to a reporter of its own, which
    // clears the pane's status as soon as that shell exits: one event unreported is the lesser
    // harm. A turn to relay still goes (the next reporter in the pane drains what it leaves).
    logLine(`claude hook: cannot find the Claude process above ${process.ppid}; ${event} not reported`);
  }

  const subagentId = process.env.CORVI_SUBAGENT_ID?.trim();
  if (subagentId === undefined || subagentId === "") return;
  // Only a stop can settle a turn: no other event reads the transcript for the relay.
  if (event !== "Stop" && event !== "StopFailure") return;
  const turn = settledTurn(event, input, readTail()?.text ?? "");
  if (turn === undefined) return;
  // A turn without a key of its own (no session or transcript entry to name it) gets one here, so
  // its retries and the reporter's are recorded once.
  const key = turn.key ?? `claude-${event === "Stop" ? "stop" : "failure"}-${stopNonce()}`;
  await relayTurn(subagentId, { ...turn, key }, ensureReporter);
};

main().catch((error: unknown) => {
  logLine(`claude hook: ${error instanceof Error ? error.message : String(error)}`);
});
