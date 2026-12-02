/**
 * The one command every hook in `hooks/hooks.json` runs (through `bin/hook`): it turns a Claude
 * Code hook event into the state the event implies, writes it for the session's reporter, makes
 * sure that reporter is running, and — on `SessionStart` — prints the CLI guide as additional
 * context.
 *
 * It must never get in Claude's way: it only reads and writes small files, starts the reporter
 * detached, and exits 0 whatever happens. Its own failures go to the Corvi log, not the pane.
 *
 * The Claude process is the nearest ancestor that is not a shell (`hookOwner`): Claude runs the
 * hook through a shell, and `bin/hook` replaces its own with this runtime. That pid keys the
 * reporter, which lives as long as it does.
 *
 *   bin/hook <HookEvent>   (hook input JSON on stdin)
 */
import { spawn } from "node:child_process";
import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { fileURLToPath } from "node:url";

import {
  afterLastAssistant,
  firstSentence,
  isHookEvent,
  lastAssistantText,
  sessionTitle,
  stateAfter,
  type HookEvent,
  type StateChange,
} from "../agent-state.ts";
import { sessionStartOutput } from "../cli-guide.ts";
import { logLine } from "./log.ts";
import { hookOwner } from "./processes.ts";
import { reporterDir, reporterFiles, reporterRunning, updateState } from "./state.ts";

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
const tail = (path: string, bytes: number): { readonly text: string; readonly start: number } | undefined => {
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
const fromTranscript = (event: HookEvent, input: unknown, change: StateChange): StateChange => {
  const named = event === "Stop" || event === "SessionStart";
  const watched = (event === "Stop" || event === "StopFailure") && change.status === "waiting";
  if (!named && !watched) return change;
  const transcript = transcriptPathOf(input);
  if (transcript === undefined) return change;
  const end = tail(transcript, TRANSCRIPT_TAIL_BYTES);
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

const main = async (): Promise<void> => {
  const event = process.argv[2];
  const sessionId = process.env.CORVI_SESSION_ID;
  // Outside a Corvi terminal there is nothing to report to (`bin/hook` already stops there).
  if (!isHookEvent(event) || sessionId === undefined || sessionId === "") return;
  const input = parse(await readStdin());
  const claudePid = hookOwner(process.ppid);
  const files = reporterFiles(reporterDir(process.env), sessionId, claudePid);

  updateState(
    files,
    (previous) => {
      const change = stateAfter(event, input, previous);
      return change === undefined ? undefined : fromTranscript(event, input, change);
    },
    // A session that starts or ends is a new one: the old name is not its name.
    { keepName: event !== "SessionStart" && event !== "SessionEnd" },
  );
  if (!reporterRunning(files.pid)) startReporter(sessionId, claudePid);

  if (event === "SessionStart") {
    const output = sessionStartOutput(process.env);
    if (output !== undefined) process.stdout.write(`${output}\n`);
  }
};

main().catch((error: unknown) => {
  logLine(`claude hook: ${error instanceof Error ? error.message : String(error)}`);
});
