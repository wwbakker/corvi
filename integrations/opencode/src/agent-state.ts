/**
 * Agent state: publishes whether opencode is working or waiting for you, why it is waiting, and
 * what the session is called, so anything outside the terminal can tell the difference — Corvi's
 * window strip and its notifications, another program.
 *
 * The one channel is the Corvi CLI (`corvi status`), which posts to the server; identity comes
 * from the pty environment the host seeds (`CORVI_SESSION_ID`/`CORVI_SESSION_INCARNATION`), so any
 * Corvi session — an interactive shell, an action run, a subagent — is reported. A program that
 * cannot run the CLI may instead write the same status as an OSC 1337 `corvi=` sequence, which the
 * host parses and the server treats as a fallback (docs/manual/terminals.md).
 */
import type { Exec } from "./relay-core.ts";
import type { Sessions } from "./sessions.ts";

/** The heartbeat interval while working; the default keeps a window that lost its reporter from
 * saying "working" for long, and `0` disables it. `CORVI_STATUS_HEARTBEAT_MS` overrides it. */
const heartbeatMs = (): number => {
  const value = Number(process.env.CORVI_STATUS_HEARTBEAT_MS);
  return Number.isFinite(value) && value >= 0 ? value : 20_000;
};

/** The first sentence of the last assistant message, as one line: the notification says the
 * session's name and then this, so it has to be short and finite. A message that never ends a
 * sentence is cut and marked. Deliberately the same six lines as the pi reporter's: both files
 * are loaded by their agent outside Corvi's module graph and share nothing but the protocol. */
export const firstSentence = (text: string, cap = 180): string => {
  const collapsed = text.replace(/\s+/g, " ").trim();
  const end = collapsed.search(/[.!?](?:\s|$)/);
  const sentence = end === -1 ? collapsed : collapsed.slice(0, end + 1);
  return sentence.length > cap ? `${sentence.slice(0, cap - 1).trimEnd()}…` : sentence;
};

/** What the pane reports. */
export type PaneStatus = {
  readonly state: "working" | "waiting";
  /** Why it waits. A session that was never prompted waits without saying why. */
  readonly reason?: "done" | "input";
  /** The turn is stopped at a prompt of its own, not at its end. */
  readonly blocked?: boolean;
  readonly sessionName?: string;
  /** opencode's own id of the session, which `opencode --session` takes. */
  readonly agentSession?: string;
  readonly message?: string;
};

/** The status the sessions add up to. A prompt wins over a run: whatever else goes on, something
 * stands still until the user acts. */
export const paneStatus = (sessions: Sessions): PaneStatus => {
  const session = sessions.current();
  const named = {
    ...(session?.title === undefined ? {} : { sessionName: session.title }),
    ...(session === undefined ? {} : { agentSession: session.id }),
  };
  const said = (text: string): { readonly message?: string } => {
    const message = firstSentence(text);
    return message === "" ? {} : { message };
  };
  const prompt = sessions.openPrompt();
  if (prompt !== undefined)
    return { state: "waiting", reason: "input", blocked: true, ...named, ...said(prompt.text) };
  // What was said so far is not the news while more is being written.
  if (sessions.anyBusy()) return { state: "working", ...named };
  const outcome = session?.outcome;
  if (outcome?.type === "failed")
    return { state: "waiting", reason: "input", ...named, ...said(outcome.error) };
  return {
    state: "waiting",
    ...(outcome === undefined ? {} : { reason: "done" as const }),
    ...named,
    ...said(session?.answer.join(" ") ?? ""),
  };
};

/** The exit code `corvi` gives a call it refuses as wrongly made: an unknown option, for one. */
const USAGE_EXIT = 2;

/** The `corvi` arguments that publish a status. */
export const statusArgs = (status: PaneStatus): readonly string[] => [
  "status",
  status.state,
  ...(status.reason === undefined ? [] : ["--reason", status.reason]),
  ...(status.blocked === true ? ["--blocked"] : []),
  "--name",
  "opencode",
  ...(status.sessionName === undefined ? [] : ["--session-name", status.sessionName]),
  ...(status.agentSession === undefined ? [] : ["--agent-session", status.agentSession]),
  ...(status.message === undefined ? [] : ["--message", status.message]),
];

export type Reporter = {
  /** Publish what the sessions add up to now, when that differs from what was published. */
  readonly update: () => void;
  /** Stop, and say the agent is gone. Resolves once that is published. */
  readonly stop: () => Promise<void>;
};

/** Report `sessions` until stopped. One `corvi` runs at a time and the latest status goes next, so
 * statuses land in the order they happened. */
export const startReporter = (sessions: Sessions, exec: Exec, log: (message: string) => void): Reporter => {
  let wanted: PaneStatus | undefined;
  let published = "";
  let sending: Promise<void> | undefined;
  let failing = false;
  let stopped = false;

  const send = async (args: readonly string[]): Promise<number> => {
    const result = await exec(args);
    // One run of failures is one line in the log.
    if (result.code !== 0 && result.code !== USAGE_EXIT && !failing)
      log(`status publish failed: corvi exited ${result.code}: ${result.stderr.trim()}`);
    failing = result.code !== 0;
    return result.code;
  };

  const drain = async (): Promise<void> => {
    while (wanted !== undefined) {
      const status = wanted;
      wanted = undefined;
      // A `corvi` older than this plugin refuses the session's id, and an older one the reason too;
      // the status itself still has to land, so it goes again without them, the newest first.
      const { agentSession, ...unnamed } = status;
      const { reason, blocked: _blocked, ...plain } = unnamed;
      let code = await send(statusArgs(status));
      if (code === USAGE_EXIT && agentSession !== undefined) code = await send(statusArgs(unnamed));
      if (code === USAGE_EXIT && reason !== undefined) code = await send(statusArgs(plain));
      if (code === USAGE_EXIT) log("status publish refused by corvi");
    }
    sending = undefined;
  };

  const publish = (status: PaneStatus): void => {
    wanted = status;
    sending ??= drain();
  };

  let heartbeat: ReturnType<typeof setInterval> | undefined;
  const beat = (working: boolean): void => {
    if (!working) {
      clearInterval(heartbeat);
      heartbeat = undefined;
      return;
    }
    const ms = heartbeatMs();
    if (heartbeat !== undefined || ms === 0) return;
    // Published again while working: a reporter that dies mid-turn would otherwise leave the
    // window saying "working" forever. The server treats an old `working` as stale.
    heartbeat = setInterval(() => publish(paneStatus(sessions)), ms);
    heartbeat.unref?.();
  };

  const update = (): void => {
    if (stopped) return;
    const status = paneStatus(sessions);
    const key = JSON.stringify(status);
    if (key === published) return;
    published = key;
    beat(status.state === "working");
    publish(status);
  };

  // A session that has just started is waiting for its first prompt, and has said nothing yet.
  update();

  return {
    update,
    stop: async () => {
      stopped = true;
      beat(false);
      wanted = undefined;
      await sending;
      await send(["status", "clear"]);
    },
  };
};
