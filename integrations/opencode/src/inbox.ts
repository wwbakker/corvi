/**
 * The opencode half of the inbox loop: wires opencode's shell and `client.session.promptAsync`
 * onto the shared loop in `./inbox-core.ts`, in a pane whose questions go through Corvi.
 *
 * A prompt needs a session to go to. The pane's session is the one the user talks in: the last
 * session without a parent that a prompt of theirs went into, which the events name.
 */
import type { Hooks, PluginInput, PluginModule } from "@opencode-ai/plugin";

import { inboxLoop, inboxOfSession } from "./inbox-core.ts";
import { logLine } from "./node/log.ts";
import { abortableSleep } from "./relay-core.ts";

export { inboxLoop, inboxOfSession, type InboxExecResult, type InboxHarness } from "./inbox-core.ts";

type HookEvent = Parameters<NonNullable<Hooks["event"]>>[0]["event"];

/** Which session is the pane's own, from opencode's events: the session of the last prompt that
 * was not a subagent's (a child session, named by `parentID`). Pure state, testable without
 * opencode. */
export const trackSession = (): {
  readonly see: (event: HookEvent) => void;
  readonly current: () => string | undefined;
} => {
  const children = new Set<string>();
  let current: string | undefined;
  return {
    see: (event: HookEvent): void => {
      switch (event.type) {
        case "session.created":
        case "session.updated": {
          const info = event.properties.info;
          if (info.parentID) children.add(info.id);
          else children.delete(info.id);
          return;
        }
        case "session.deleted": {
          const id = event.properties.info.id;
          children.delete(id);
          if (current === id) current = undefined;
          return;
        }
        case "message.updated": {
          const info = event.properties.info;
          if (info.role === "user" && !info.summary && !children.has(info.sessionID))
            current = info.sessionID;
          return;
        }
      }
    },
    current: () => current,
  };
};

const inbox: PluginModule = {
  id: "corvi-inbox",
  server: async (input: PluginInput): Promise<Hooks> => {
    if (!inboxOfSession()) return { event: async (): Promise<void> => {} };

    const session = trackSession();
    const controller = new AbortController();
    const signal = controller.signal;
    void inboxLoop({
      exec: async (args) => {
        const command = ["corvi", ...args].map((value) => `'${value.replaceAll("'", "'\\''")}'`).join(" ");
        const result = await input.$`sh -c ${command}`.quiet().nothrow();
        return {
          code: result.exitCode ?? 1,
          stdout: result.stdout.toString(),
          stderr: result.stderr.toString(),
        };
      },
      submit: async (text) => {
        const id = session.current();
        if (id === undefined) {
          // Nothing was ever prompted here, so nothing was asked from here either: the agent that
          // did ask reads the answers on its next Corvi tool call.
          logLine("the inbox notice has no session to go to; it is left for the next tool call");
          return;
        }
        await input.client.session.promptAsync({ path: { id }, body: { parts: [{ type: "text", text }] } });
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

    return {
      dispose: async (): Promise<void> => {
        controller.abort();
      },
      event: async ({ event }: { event: HookEvent }): Promise<void> => {
        try {
          session.see(event);
        } catch {
          // Leave the loop intact on unexpected event shapes.
        }
      },
    };
  },
};

export default inbox;
