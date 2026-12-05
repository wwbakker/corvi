/**
 * The one command every hook in `plugin/hooks.json` runs (through `plugin/bin/hook`): it answers agy, turns the
 * event into the state it implies, writes that for the session's reporter, makes sure the reporter
 * is running, and — in a subagent's pane, when a turn has settled — relays the turn's answer to
 * Corvi. (Corvi's tools come from the plugin's MCP server, `plugin/mcp_config.json`, not from a hook.)
 *
 * It must never get in agy's way: it answers `{}` before anything else (agy reads the answer from
 * stdout, and `{}` changes nothing for these events), only reads and writes small files, starts the
 * reporter detached, and exits 0 whatever happens. Its own failures go to the Corvi log, not the
 * pane. agy runs hooks synchronously, so the one call it waits for — relaying a turn — has a
 * timeout well inside the hook's own.
 *
 * The agy process is the nearest ancestor that is not a shell (`hookOwner`). That pid keys the
 * reporter, which lives as long as it does.
 *
 *   plugin/bin/hook <HookEvent>   (hook input JSON on stdin)
 */
import { execFile, spawn } from "node:child_process";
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
  stoppedIdle,
  transcriptPathOf,
  turnArgs,
  type HookEvent,
  type StateChange,
} from "../agent-state.ts";
import { logLine } from "./log.ts";
import { hookOwner } from "./processes.ts";
import { reporterDir, reporterFiles, reporterHolder, updateState } from "./state.ts";

/** How much of a transcript's end is read for the last answer: enough for any one answer, and
 * never the whole of a long session. */
const TRANSCRIPT_TAIL_BYTES = 512 * 1024;

/** How much of a transcript's start is read for the title: the first request. */
const TRANSCRIPT_HEAD_BYTES = 256 * 1024;

/** How long relaying a turn may take: well inside the `Stop` hook's own timeout (plugin/hooks.json). */
const RELAY_TIMEOUT_MS = 15_000;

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

/** Relay a subagent's settled turn: `corvi subagent turn`, awaited. A failure is logged; the
 * orchestrator still sees the subagent waiting and can look at its pane. */
const relayTurn = (args: readonly string[]): Promise<void> =>
  new Promise((resolve) => {
    execFile("corvi", [...args], { timeout: RELAY_TIMEOUT_MS }, (error, _stdout, stderr) => {
      if (error !== null)
        logLine(`antigravity hook: relaying the turn failed: ${stderr.trim() || error.message}`);
      resolve();
    });
  });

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
  const files = reporterFiles(reporterDir(process.env), sessionId, agyPid);
  const transcript = transcriptPathOf(input);
  const settled = event === "Stop" && stoppedIdle(input);
  const tail =
    settled && transcript !== undefined ? slice(transcript, TRANSCRIPT_TAIL_BYTES, "end") : undefined;
  const answer = tail === undefined ? "" : lastAnswerText(tail);

  updateState(
    files,
    () => {
      const change = stateAfter(event, input);
      return change === undefined ? undefined : fromTranscript(event, transcript, change, answer);
    },
    // A new conversation is a new session: the old name is not its name.
    { keepName: event !== "SessionStart" },
  );
  // Only when the reporter is known to be gone: a lookup that failed is not a dead reporter.
  if (reporterHolder(files.pid) === "stopped") startReporter(sessionId, agyPid);

  const subagentId = process.env.CORVI_SUBAGENT_ID?.trim();
  const conversationId = conversationIdOf(input);
  if (settled && subagentId !== undefined && subagentId !== "" && conversationId !== undefined) {
    await relayTurn(
      turnArgs({
        subagentId,
        conversationId,
        stepIndex: tail === undefined ? undefined : lastStepIndex(tail),
        answer,
      }),
    );
  }
};

main().catch((error: unknown) => {
  logLine(`antigravity hook: ${error instanceof Error ? error.message : String(error)}`);
});
