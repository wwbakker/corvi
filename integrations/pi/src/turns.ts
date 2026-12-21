/**
 * The pi half of the subagent conversational relay: wires pi's events and `sendUserMessage` onto
 * the shared relay loop in `./relay-core.ts`.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import { failureOf, fullTextOf } from "./agent-state.ts";
import { logLine } from "./node/log.ts";
import {
  abortableSleep,
  relayLoop,
  subagentOfSession,
  type FailedRun,
  type RelayHarness,
} from "./relay-core.ts";

export {
  abortable,
  abortableSleep,
  relayLoop,
  subagentOfSession,
  type Exec,
  type ExecResult,
  type FailedRun,
  type RelayHarness,
} from "./relay-core.ts";

/** pi emits `session_start` again on a session replacement (and `/reload`); a second loop would
 * share the single settle slot. A start supersedes any live loop so a session is never left
 * without a relay. `session_shutdown` stops the loop and is idempotent. */
export default function (pi: ExtensionAPI): void {
  let settle: ((run: string | FailedRun | undefined) => void) | undefined;
  let lastAssistant = "";
  /** Why the last run failed. pi may retry after it, so each run's end says it anew. */
  let failed: string | undefined;
  let controller: AbortController | undefined;

  const stop = (): void => {
    controller?.abort();
    controller = undefined;
    settle = undefined;
    lastAssistant = "";
    failed = undefined;
  };

  pi.on("agent_end", async (event) => {
    failed = failureOf(event.messages);
    for (const message of [...event.messages].reverse()) {
      const text = fullTextOf(message);
      if (text) {
        lastAssistant = text;
        return;
      }
    }
  });
  pi.on("agent_settled", async () => {
    const done = settle;
    settle = undefined;
    const text = lastAssistant || undefined;
    done?.(failed === undefined ? text : { failed, ...(text === undefined ? {} : { text }) });
    lastAssistant = "";
    failed = undefined;
  });

  pi.on("session_start", async () => {
    stop();
    const subagentId = subagentOfSession();
    if (subagentId === undefined) return;
    controller = new AbortController();
    const signal = controller.signal;
    const harness: RelayHarness = {
      exec: async (args) => pi.exec("corvi", [...args]),
      submit: async (text) => {
        await pi.sendUserMessage(text, { deliverAs: "followUp", expandPromptTemplates: false });
      },
      settled: () =>
        new Promise<string | FailedRun | undefined>((resolve) => {
          settle = resolve;
        }),
      sleep: (ms) => abortableSleep(ms, signal),
      signal,
      log: (message) => logLine(message),
    };
    void relayLoop(subagentId, harness).catch((error: unknown) => {
      try {
        logLine(`the relay stopped with an error: ${error instanceof Error ? error.message : String(error)}`);
      } catch {
        // A sink that cannot write must not become an unhandled rejection.
      }
    });
  });

  pi.on("session_shutdown", async () => {
    stop();
  });
}
