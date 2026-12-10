import { expect, test } from "bun:test";

import { startInbox } from "../src/inbox.ts";
import { trackSessions } from "../src/sessions.ts";
import { created, queued } from "./events.ts";

/** Where a notice goes. (The loop itself is tested in `integrations/pi/test`.) */
const submitted = async (
  prompted: boolean,
): Promise<{ readonly prompts: unknown[]; readonly logs: string[] }> => {
  const controller = new AbortController();
  const sessions = trackSessions({ onExpired: () => {} });
  sessions.see(created("ses_1"));
  if (prompted) sessions.see(queued("ses_1", "m1"));
  const prompts: unknown[] = [];
  const logs: string[] = [];
  let given = false;
  startInbox({
    context: {
      session: {
        get: async ({ sessionID }) => ({ id: sessionID }),
        prompt: async (input) => {
          prompts.push(input);
          return { id: "m2" };
        },
      },
    },
    sessions,
    exec: async () => {
      if (given) await new Promise(() => {});
      given = true;
      return { code: 0, stdout: JSON.stringify({ status: "notice", text: "Answers are in." }), stderr: "" };
    },
    signal: controller.signal,
    log: (line) => logs.push(line),
  });
  await Bun.sleep(20);
  controller.abort();
  return { prompts, logs };
};

test("an inbox notice goes to the session the user last prompted, and nowhere without one", async () => {
  expect(await submitted(true)).toEqual({
    prompts: [{ sessionID: "ses_1", text: "Answers are in." }],
    logs: [],
  });
  const without = await submitted(false);
  expect(without.prompts).toEqual([]);
  expect(without.logs).toHaveLength(1);
});
