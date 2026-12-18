/**
 * The opencode half of the subagent conversational relay: wires opencode's sessions onto the
 * shared relay loop in `./relay-core.ts`.
 *
 * Corvi starts a subagent's opencode on a session it made for it and names that session in
 * `CORVI_OPENCODE_SESSION_ID` (`@corvi/opencode-harness`, `src/launch.ts`).
 */
import type { HostEvent, PluginContext } from "./host.ts";
import { abortableSleep, relayLoop, type Exec, type FailedRun } from "./relay-core.ts";
import type { Sessions } from "./sessions.ts";

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** The opencode session a subagent's turns go to, or undefined when Corvi named none. */
export const opencodeSessionOf = (env: NodeJS.ProcessEnv = process.env): string | undefined =>
  env.CORVI_OPENCODE_SESSION_ID?.trim() || undefined;

export type Relay = {
  /** Called after each event reached `sessions`, and without one when time changed them. */
  readonly update: (event?: HostEvent) => void;
  /** Events were missed, and the end of the turn in flight may be among them: settle it saying so,
   * rather than wait for an end that never comes. */
  readonly eventsLost: () => void;
};

/** The turn in flight. */
type Turn = {
  readonly settle: (reply: string | FailedRun | undefined) => void;
  /** Our message's id, once opencode answered the prompt. */
  messageID: string | undefined;
  /** The user messages queued since the turn began. Until ours is among them, a quiet session is
   * the one before the turn, not its end. */
  readonly queued: Set<string>;
};

/** Relay a subagent's turns until the signal aborts. */
export const startRelay = (input: {
  readonly subagentId: string;
  readonly sessionID: string;
  readonly context: Pick<PluginContext, "session">;
  readonly sessions: Sessions;
  readonly exec: Exec;
  readonly signal: AbortSignal;
  readonly log: (message: string) => void;
}): Relay => {
  const { sessionID, sessions, signal, log } = input;
  let turn: Turn | undefined;
  let reply: Promise<string | FailedRun | undefined> = Promise.resolve(undefined);

  const settle = (run: string | FailedRun | undefined): void => {
    const settled = turn;
    turn = undefined;
    settled?.settle(run);
  };

  const settleWhenQuiet = (): void => {
    if (turn?.messageID === undefined || !turn.queued.has(turn.messageID)) return;
    if (sessions.busy(sessionID)) return;
    const session = sessions.get(sessionID);
    const text = session?.answer.join("\n\n").trim() || undefined;
    settle(
      session?.outcome?.type === "failed"
        ? { failed: session.outcome.error, ...(text === undefined ? {} : { text }) }
        : text,
    );
  };

  void relayLoop(input.subagentId, {
    exec: input.exec,
    submit: async (text) => {
      // Made before the prompt goes in, so a run that ends at once still has a turn to settle.
      const settled = Promise.withResolvers<string | FailedRun | undefined>();
      const own: Turn = { settle: settled.resolve, messageID: undefined, queued: new Set() };
      reply = settled.promise;
      turn = own;
      try {
        const { id } = await input.context.session.prompt({ sessionID, text });
        own.messageID = id;
        // A short run's events may all have come before the prompt's own answer.
        settleWhenQuiet();
      } catch (error) {
        log(`injecting the message failed: ${messageOf(error)}`);
        // No run will end this turn: say so, rather than leave the orchestrator waiting.
        settle({ failed: `the message could not be given to opencode: ${messageOf(error)}` });
      }
    },
    settled: () => reply,
    sleep: (ms) => abortableSleep(ms, signal),
    signal,
    log,
  }).catch((error: unknown) => log(`the relay stopped with an error: ${messageOf(error)}`));

  return {
    update: (event) => {
      if (
        event?.type === "session.inbox.enqueued" &&
        event.data.sessionID === sessionID &&
        event.data.item.type === "user"
      )
        turn?.queued.add(event.data.inboxID);
      settleWhenQuiet();
    },
    eventsLost: () =>
      settle({
        failed: "Corvi lost track of this turn: opencode's event stream broke off. Its window has the answer",
      }),
  };
};
