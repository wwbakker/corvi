/**
 * The opencode half of the subagent conversational relay: wires opencode's plugin events and
 * `client.session.promptAsync` onto the shared relay loop in `./relay-core.ts`.
 */
import type { Hooks, PluginInput, PluginModule } from "@opencode-ai/plugin";

import { trackAnswer } from "./agent-state.ts";
import { logLine } from "./node/log.ts";
import { abortableSleep, relayLoop, subagentOfSession, type Exec } from "./relay-core.ts";

export {
  abortable,
  abortableSleep,
  relayLoop,
  subagentOfSession,
  type Exec,
  type ExecResult,
  type RelayHarness,
} from "./relay-core.ts";

type HookEvent = Parameters<NonNullable<Hooks["event"]>>[0]["event"];

const relay: PluginModule = {
  id: "corvi-relay",
  server: async (input: PluginInput): Promise<Hooks> => {
    const subagentId = subagentOfSession();
    if (subagentId === undefined) return { event: async (): Promise<void> => {} };

    const answer = trackAnswer();
    let settle: ((text: string | undefined) => void) | undefined;

    const settleNow = (): void => {
      const done = settle;
      settle = undefined;
      done?.(answer.fullAnswer() || undefined);
    };

    const exec: Exec = async (args) => {
      const command = ["corvi", ...args].map((value) => `'${value.replaceAll("'", "'\\''")}'`).join(" ");
      const result = await input.$`sh -c ${command}`.quiet().nothrow();
      return {
        code: result.exitCode ?? 1,
        stdout: result.stdout.toString(),
        stderr: result.stderr.toString(),
      };
    };

    const controller = new AbortController();
    const signal = controller.signal;
    void relayLoop(subagentId, {
      exec,
      submit: async (text) => {
        await input.client.session
          .promptAsync({ path: { id: subagentId }, body: { parts: [{ type: "text", text }] } })
          .catch((error: unknown) => {
            logLine(
              `injecting the message failed: ${error instanceof Error ? error.message : String(error)}`,
            );
          });
      },
      settled: () =>
        new Promise<string | undefined>((resolve) => {
          settle = resolve;
        }),
      sleep: (ms) => abortableSleep(ms, signal),
      signal,
      log: (message) => logLine(message),
    }).catch((error: unknown) => {
      try {
        logLine(`the relay stopped with an error: ${error instanceof Error ? error.message : String(error)}`);
      } catch {
        // A sink that cannot write must not become an unhandled rejection.
      }
    });

    return {
      dispose: async (): Promise<void> => {
        controller.abort();
      },
      event: async ({ event }: { event: HookEvent }): Promise<void> => {
        try {
          switch (event.type) {
            case "message.updated": {
              const info = event.properties.info;
              if (info.sessionID !== subagentId) return;
              if (info.role === "user") {
                if (info.summary) return;
                answer.clear();
              } else if (!info.summary) {
                answer.begin(info.id);
              }
              return;
            }
            case "message.part.updated": {
              const part = event.properties.part;
              if (part.sessionID !== subagentId) return;
              if (part.type === "text") answer.addPart(part.messageID, part.id, part.text, part.ignored);
              return;
            }
            case "session.status": {
              if (event.properties.sessionID !== subagentId) return;
              if (event.properties.status.type === "idle") settleNow();
              return;
            }
            case "session.idle": {
              if (event.properties.sessionID !== subagentId) return;
              settleNow();
              return;
            }
            case "session.error": {
              if (subagentId !== undefined && event.properties.sessionID !== subagentId) return;
              settleNow();
              return;
            }
          }
        } catch {
          // Leave the relay intact on unexpected event shapes.
        }
      },
    };
  },
};

export default relay;
