/**
 * The opencode half of the inbox loop: wires opencode's sessions onto the shared loop in
 * `./inbox-core.ts`, in a pane whose questions go through Corvi.
 *
 * A prompt needs a session to go to. The pane's session is the one the user talks in: the last
 * session without a parent that a prompt went into.
 */
import type { PluginContext } from "./host.ts";
import { inboxLoop } from "./inbox-core.ts";
import { abortableSleep, type Exec } from "./relay-core.ts";
import type { Sessions } from "./sessions.ts";

/** Submit the inbox's notices until the signal aborts. */
export const startInbox = (input: {
  readonly context: Pick<PluginContext, "session">;
  readonly sessions: Sessions;
  readonly exec: Exec;
  readonly signal: AbortSignal;
  readonly log: (message: string) => void;
}): void => {
  const { signal, log } = input;
  void inboxLoop({
    exec: input.exec,
    submit: async (text) => {
      const session = input.sessions.current();
      if (session === undefined) {
        // Nothing was ever prompted here, so nothing was asked from here either: the agent that
        // did ask reads the answers on its next Corvi tool call.
        log("the inbox notice has no session to go to; it is left for the next tool call");
        return;
      }
      await input.context.session.prompt({ sessionID: session.id, text });
    },
    sleep: (ms) => abortableSleep(ms, signal),
    signal,
    log,
  }).catch((error: unknown) =>
    log(`the inbox loop stopped with an error: ${error instanceof Error ? error.message : String(error)}`),
  );
};
