import { expect, test } from "bun:test";

import { submitFirstPrompt, takeFirstPrompt } from "../src/first-prompt.ts";
import type { PluginContext } from "../src/host.ts";

test("a window's first prompt is taken once, out of the environment, for the session Corvi named", () => {
  const env: NodeJS.ProcessEnv = {
    CORVI_OPENCODE_SESSION_ID: "ses_w",
    CORVI_OPENCODE_FIRST_PROMPT: "Fix the login",
  };
  expect(takeFirstPrompt(env)).toEqual({ sessionID: "ses_w", text: "Fix the login" });
  expect(env.CORVI_OPENCODE_FIRST_PROMPT).toBeUndefined();
  expect(takeFirstPrompt(env)).toBeUndefined();
  // Without a session there is nowhere to submit it; a blank prompt is none.
  expect(takeFirstPrompt({ CORVI_OPENCODE_FIRST_PROMPT: "Fix it" })).toBeUndefined();
  expect(
    takeFirstPrompt({ CORVI_OPENCODE_SESSION_ID: "ses_w", CORVI_OPENCODE_FIRST_PROMPT: " " }),
  ).toBeUndefined();
});

test("the first prompt is submitted to its session, and a refusal is logged", async () => {
  const asked: unknown[] = [];
  const logged: string[] = [];
  const session = (fails: boolean): PluginContext["session"] => ({
    get: () => Promise.reject(new Error("not used")),
    prompt: (input: { readonly sessionID: string; readonly text: string }) => {
      asked.push(input);
      return fails ? Promise.reject(new Error("no such session")) : Promise.resolve({ id: "m1" });
    },
  });
  await submitFirstPrompt({ session: session(false) }, { sessionID: "ses_w", text: "Go" }, (line) =>
    logged.push(line),
  );
  expect(asked).toEqual([{ sessionID: "ses_w", text: "Go" }]);
  expect(logged).toEqual([]);
  await submitFirstPrompt({ session: session(true) }, { sessionID: "ses_w", text: "Go" }, (line) =>
    logged.push(line),
  );
  expect(logged).toEqual(["the window's first prompt was not submitted: no such session"]);
});
