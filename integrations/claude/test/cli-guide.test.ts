import { test, expect } from "bun:test";

import { guideText, sessionStartOutput } from "../src/cli-guide.ts";

/**
 * The CLI guide's gated half: inside a Corvi pane the `SessionStart` hook hands Claude the
 * pointer as additional context, and outside one it prints nothing at all. The text itself is
 * `test/server/cliGuide.test.ts`'s subject (pinned equal to pi's and opencode's).
 */
test("inside Corvi the guide is SessionStart context, outside nothing is printed", () => {
  const output = sessionStartOutput({ CORVI_CHANGE_ID: "PROJ-1" });
  expect(output).toBeDefined();
  expect(JSON.parse(output ?? "{}")).toEqual({
    hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: guideText("PROJ-1") },
  });
  expect(sessionStartOutput({})).toBeUndefined();
  expect(sessionStartOutput({ CORVI_CHANGE_ID: "" })).toBeUndefined();
});
