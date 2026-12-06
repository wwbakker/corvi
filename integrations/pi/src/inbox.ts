/**
 * The pi half of the inbox loop: wires `pi.exec` and `sendUserMessage` onto the shared loop in
 * `./inbox-core.ts`, in a pane whose questions go through Corvi.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import { inboxLoop, inboxOfSession } from "./inbox-core.ts";
import { logLine } from "./node/log.ts";
import { abortableSleep } from "./relay-core.ts";

export { inboxLoop, inboxOfSession, type InboxExecResult, type InboxHarness } from "./inbox-core.ts";

/** pi emits `session_start` again on a session replacement (and `/reload`): a start supersedes
 * any live loop, so there is never more than one. `session_shutdown` stops it. */
export default function (pi: ExtensionAPI): void {
  let controller: AbortController | undefined;

  const stop = (): void => {
    controller?.abort();
    controller = undefined;
  };

  pi.on("session_start", async () => {
    stop();
    if (!inboxOfSession()) return;
    controller = new AbortController();
    const signal = controller.signal;
    void inboxLoop({
      exec: async (args) => pi.exec("corvi", [...args]),
      // Corvi hands the notice out only while the agent is idle; should a run have begun since,
      // the notice follows it rather than steering it.
      submit: async (text) => {
        await pi.sendUserMessage(text, { deliverAs: "followUp", expandPromptTemplates: false });
      },
      sleep: (ms) => abortableSleep(ms, signal),
      signal,
      log: (message) => logLine(message),
    }).catch((error: unknown) => {
      try {
        logLine(
          `the inbox loop stopped with an error: ${error instanceof Error ? error.message : String(error)}`,
        );
      } catch {
        // A sink that cannot write must not become an unhandled rejection.
      }
    });
  });

  pi.on("session_shutdown", async () => {
    stop();
  });
}
