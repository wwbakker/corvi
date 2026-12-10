/**
 * Agent state: publishes whether the agent is working or waiting for you, why it is waiting, what
 * the session is called, and which harness it is — so anything outside the terminal can tell the
 * difference: Corvi's window strip and its notifications, another program.
 *
 * The one channel is the Corvi CLI (`corvi status`), which posts to the server; identity comes
 * from the pty environment the host seeds (`CORVI_SESSION_ID`/`CORVI_SESSION_INCARNATION`), so
 * any Corvi session — an interactive shell, an action run, a subagent — is reported. Outside a
 * Corvi session there is nothing to publish to, and every publish is a no-op. A program that
 * cannot run the CLI may instead write the same status as an OSC 1337 `corvi=` sequence, which
 * the host parses and the server treats as a fallback (docs/manual/terminals.md).
 *
 * Install it with `bun run extension:install:pi` in the Corvi repository, which symlinks this
 * file into `~/.pi/agent/extensions/`.
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

import { logLine } from "./node/log.ts";

/** The heartbeat interval while working; the default keeps a window that lost its reporter from
 * saying "working" for long, and `0` disables it. `CORVI_STATUS_HEARTBEAT_MS` overrides it. */
const heartbeatMs = (): number => {
  const value = Number(process.env.CORVI_STATUS_HEARTBEAT_MS);
  return Number.isFinite(value) && value >= 0 ? value : 20_000;
};

/** The first sentence of the last assistant message, as one line: the notification says the
 * session's name and then this, so it has to be short and finite. A message that never ends a
 * sentence is cut and marked. */
export const firstSentence = (text: string, cap = 180): string => {
  const collapsed = text.replace(/\s+/g, " ").trim();
  const end = collapsed.search(/[.!?](?:\s|$)/);
  const sentence = end === -1 ? collapsed : collapsed.slice(0, end + 1);
  return sentence.length > cap ? `${sentence.slice(0, cap - 1).trimEnd()}…` : sentence;
};

/** The text of an assistant message, whatever else it carries (thinking, tool calls). Loosely
 * typed on purpose: this runs against pi's own message objects, and a change there should leave
 * the option empty rather than throw inside the agent loop. */
export const textOf = (message: unknown): string => {
  if (typeof message !== "object" || message === null) return "";
  const { role, content } = message as { role?: unknown; content?: unknown };
  if (role !== "assistant" || !Array.isArray(content)) return "";
  return content
    .filter(
      (part): part is { text: string } =>
        typeof part === "object" &&
        part !== null &&
        (part as { type?: unknown }).type === "text" &&
        typeof (part as { text?: unknown }).text === "string",
    )
    .map((part) => part.text)
    .join(" ");
};

/** The full text of an assistant message, for the relay: parts joined with blank lines, so
 * paragraphs and code blocks survive. `textOf` is the notification's one-line version. */
export const fullTextOf = (message: unknown): string => {
  if (typeof message !== "object" || message === null) return "";
  const { role, content } = message as { role?: unknown; content?: unknown };
  if (role !== "assistant" || !Array.isArray(content)) return "";
  return content
    .filter(
      (part): part is { text: string } =>
        typeof part === "object" &&
        part !== null &&
        (part as { type?: unknown }).type === "text" &&
        typeof (part as { text?: unknown }).text === "string",
    )
    .map((part) => part.text)
    .join("\n\n")
    .trim();
};

/** Why a run failed, when its last assistant message says it ended on an error (`stopReason`
 * `error`, with pi's `errorMessage`): what the run said before is then not its answer. Undefined for
 * a run that ended any other way. Loosely typed like `textOf`. */
export const failureOf = (messages: readonly unknown[]): string | undefined => {
  const last = messages.findLast(
    (message): message is { readonly stopReason?: unknown; readonly errorMessage?: unknown } =>
      typeof message === "object" && message !== null && (message as { role?: unknown }).role === "assistant",
  );
  if (last?.stopReason !== "error") return undefined;
  const { errorMessage } = last;
  return typeof errorMessage === "string" && errorMessage.trim() !== ""
    ? errorMessage.trim()
    : "pi gave no reason";
};

/** The exit code `corvi` gives a call it refuses as wrongly made: an unknown option, for one. */
const USAGE_EXIT = 2;

export default function (pi: ExtensionAPI): void {
  // Where this reporter can publish: a Corvi host session (the CLI/HTTP channel, identity from
  // the pty environment). Outside one there is nothing to publish to, and every publish is a
  // no-op.
  const sessionId = process.env.CORVI_SESSION_ID;
  const inCorvi = sessionId !== undefined && sessionId !== "";
  /** A failed publish is logged, not swallowed: a reporter that cannot reach the server should
   * say so somewhere the agent's operator can see. */
  const logFailure = (error: unknown): void => {
    logLine(`status publish failed: ${error instanceof Error ? error.message : String(error)}`);
  };

  let state: "working" | "waiting" = "waiting";
  /** Why it waits, once a run has settled: its turn is done, or it failed and needs you. A session
   * that has only just started waits for its first prompt, and says nothing about why. */
  let reason: "done" | "input" | undefined;
  /** Whether the last run failed. pi may retry after it, so each run's end says it anew. */
  let failed = false;
  /** The last answer's first sentence: what a notification says after the session's name — the
   * difference between "PROJ-1681 is waiting" and knowing why. */
  let lastSentence = "";
  /** pi's own id of the session it has open, which `pi --session` takes. Every event brings it. */
  let agentSession: string | undefined;

  /** Publish the whole status the agent has. The CLI command is fire-and-forget: a server or
   * host that is gone must not disturb the agent loop.
   *
   * A `corvi` older than this extension refuses `--agent-session`, and an older one `--reason` too, as
   * a usage error (exit 2, which `pi.exec` answers as a `code`, not a failure). The status itself
   * still has to land, so it goes again without them, the newest first, unless the state has changed
   * meanwhile. */
  const publish = (ctx?: ExtensionContext): void => {
    if (!inCorvi) return;
    agentSession = ctx?.sessionManager.getSessionId() ?? agentSession;
    const sessionName = pi.getSessionName();
    const published = state;
    const why = published === "waiting" && reason !== undefined ? ["--reason", reason] : [];
    const rest = [
      "--name",
      "pi",
      ...(sessionName ? ["--session-name", sessionName] : []),
      ...(lastSentence ? ["--message", lastSentence] : []),
    ];
    const which = agentSession === undefined ? [] : ["--agent-session", agentSession];
    const attempts = [
      [...why, ...rest, ...which],
      ...(which.length > 0 ? [[...why, ...rest]] : []),
      ...(why.length > 0 ? [rest] : []),
    ];
    const send = async (): Promise<void> => {
      for (const args of attempts) {
        const result = await pi.exec("corvi", ["status", published, ...args]);
        if (result.code !== USAGE_EXIT || state !== published) return;
      }
    };
    void send().catch(logFailure);
  };

  // While working, re-publish on an interval: a reporter that dies mid-turn would otherwise leave
  // the window saying "working" forever. The server also treats an old `working` as stale, so a
  // silently dead reporter clears on its own. `CORVI_STATUS_HEARTBEAT_MS=0` disables it.
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  const stopHeartbeat = (): void => {
    if (heartbeat === undefined) return;
    clearInterval(heartbeat);
    heartbeat = undefined;
  };
  const startHeartbeat = (): void => {
    stopHeartbeat();
    const ms = heartbeatMs();
    if (!inCorvi || ms === 0) return;
    heartbeat = setInterval(() => publish(), ms);
    heartbeat.unref?.();
  };

  pi.on("agent_start", async (_event, ctx) => {
    state = "working";
    // The previous answer is no longer the news while a new one is being written.
    lastSentence = "";
    failed = false;
    publish(ctx);
    startHeartbeat();
  });

  // Remember the answer here; publish it when the run settles. `agent_end` may still be followed
  // by a retry, a compaction, or queued messages. A failed run's news is its error, not what it said
  // before.
  pi.on("agent_end", async (event) => {
    const failure = failureOf(event.messages);
    failed = failure !== undefined;
    if (failure !== undefined) {
      lastSentence = firstSentence(failure);
      return;
    }
    for (const message of [...event.messages].reverse()) {
      const text = textOf(message);
      if (text) {
        lastSentence = firstSentence(text);
        return;
      }
    }
  });

  // Settled rather than ended: after `agent_end` pi may still retry, auto-compact, or pick up
  // queued follow-up messages, and none of those are "waiting for you".
  pi.on("agent_settled", async (_event, ctx) => {
    state = "waiting";
    reason = failed ? "input" : "done";
    stopHeartbeat();
    publish(ctx);
  });

  // A session that has just started is waiting for its first prompt, and has said nothing yet.
  pi.on("session_start", async (_event, ctx) => {
    state = "waiting";
    reason = undefined;
    lastSentence = "";
    failed = false;
    stopHeartbeat();
    publish(ctx);
  });

  // Naming happens after the session starts — from your first message, or `/name` — and the
  // name is the thing worth showing, so it is published whenever it changes.
  pi.on("session_info_changed", async (_event, ctx) => publish(ctx));

  // Leaving the session: it is not waiting for you, it is not there at all.
  pi.on("session_shutdown", async () => {
    stopHeartbeat();
    if (!inCorvi) return;
    void pi.exec("corvi", ["status", "clear"]).catch(logFailure);
  });
}
