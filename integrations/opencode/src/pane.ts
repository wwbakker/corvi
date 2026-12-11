/**
 * Corvi's work in one opencode process: one event subscription feeding the reporter
 * (`agent-state.ts`), the subagent relay (`turns.ts`) and the inbox loop (`inbox.ts`), and a
 * window's first prompt (`first-prompt.ts`).
 */
import { startReporter } from "./agent-state.ts";
import { submitFirstPrompt, takeFirstPrompt } from "./first-prompt.ts";
import { HOST_EVENT_TYPES, sessionOfEvent, type HostEvent, type PluginContext } from "./host.ts";
import { inboxOfSession } from "./inbox-core.ts";
import { startInbox } from "./inbox.ts";
import { abortableSleep, subagentOfSession, type Exec } from "./relay-core.ts";
import { trackSessions, type Sessions } from "./sessions.ts";
import { opencodeSessionOf, startRelay, type Relay } from "./turns.ts";

const RESUBSCRIBE_MS = 1000;
/** How long one session lookup may hold up the events behind it. */
const LOOKUP_MS = 2000;
/** How long one `corvi status` may take before it is ended: the next status, and the instance that
 * takes over, wait for it. */
const STATUS_MS = 10_000;

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** The running work of a pane. `stop` resolves once its last status is published. */
export type Pane = { readonly stop: () => Promise<void> };

/** Tell `sessions` about a session it has not seen: opencode may have made it, or resumed it,
 * before the plugin was loaded, and only its parent says whether it is the user's own. */
const lookUp = async (context: PluginContext, sessions: Sessions, sessionID: string): Promise<void> => {
  const info = await Promise.race([
    context.session.get({ sessionID }).catch(() => undefined),
    abortableSleep(LOOKUP_MS).then(() => undefined),
  ]);
  sessions.know(info ?? { id: sessionID });
};

/** Start Corvi's work in this process. `execWith` makes the CLI runner; a call made with a signal
 * ends when it aborts. */
export const startPane = (
  context: PluginContext,
  execWith: (signal: AbortSignal) => Exec,
  log: (message: string) => void,
): Pane => {
  const controller = new AbortController();
  const signal = controller.signal;
  const exec = execWith(signal);
  let relay: Relay | undefined;

  const sessions = trackSessions({ onExpired: () => changed() });
  const reporter = startReporter(sessions, (args) => execWith(AbortSignal.timeout(STATUS_MS))(args), log);
  const changed = (event?: HostEvent): void => {
    relay?.update(event);
    reporter.update();
  };

  const listen = async (): Promise<void> => {
    while (!signal.aborted) {
      try {
        for await (const value of context.event.subscribe({ types: HOST_EVENT_TYPES, signal })) {
          if (signal.aborted) return;
          // The subscription answers only the types asked for, which `HostEvent` describes.
          const event = value as HostEvent;
          try {
            const sessionID = sessionOfEvent(event);
            if (sessionID !== undefined && event.type !== "session.created" && !sessions.knows(sessionID))
              await lookUp(context, sessions, sessionID);
            sessions.see(event);
            changed(event);
          } catch (error) {
            // An event of another shape than expected is one fact missed, not the end of the rest.
            log(`could not read opencode's event ${event.type}: ${messageOf(error)}`);
          }
        }
      } catch (error) {
        if (!signal.aborted) log(`opencode's event stream failed: ${messageOf(error)}`);
      }
      if (signal.aborted) return;
      sessions.forgetActivity();
      relay?.eventsLost();
      changed();
      await abortableSleep(RESUBSCRIBE_MS, signal);
    }
  };
  void listen();

  const subagentId = subagentOfSession();
  const sessionID = opencodeSessionOf();
  if (subagentId !== undefined && sessionID !== undefined) {
    relay = startRelay({ subagentId, sessionID, context, sessions, exec, signal, log });
  } else if (subagentId !== undefined) {
    log("no CORVI_OPENCODE_SESSION_ID in this subagent's pane: its turns are not relayed");
  }
  const first = subagentId === undefined ? takeFirstPrompt() : undefined;
  if (first !== undefined) void submitFirstPrompt(context, first, log);
  if (inboxOfSession()) startInbox({ context, sessions, exec, signal, log });

  return {
    stop: async () => {
      controller.abort();
      sessions.stop();
      await reporter.stop();
    },
  };
};
