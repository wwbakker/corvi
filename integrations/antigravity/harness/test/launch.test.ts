import { expect, test } from "bun:test";

import { antigravity } from "../src/node/index.ts";

const startOf = antigravity.subagent.launch;

test("agy continues its directory's conversation, with that directory trusted for the session", () => {
  expect(
    startOf({
      sessionId: "s",
      label: "L",
      cwd: "/c/s",
      model: "gemini-4-neon",
      effort: "high",
    }),
  ).toEqual({
    command: "agy",
    args: [
      "--settings",
      '{"trustedWorkspaces":["/c/s"]}',
      "--model",
      "gemini-4-neon",
      "--effort",
      "high",
      "--continue",
    ],
  });
  // A level agy does not accept is not passed.
  expect(
    startOf({
      sessionId: "s",
      label: "L",
      cwd: "/c",
      effort: "off",
    }).args,
  ).toEqual(["--settings", '{"trustedWorkspaces":["/c"]}', "--continue"]);
  // The message to start on goes in at launch, as text only; pi and opencode ask for theirs.
  const prompt = "Review it.\r\nThen /help.\u001b[2J";
  expect(
    startOf({
      sessionId: "s",
      label: "L",
      cwd: "/c",
      prompt,
    }).args.slice(-3),
  ).toEqual(["--continue", "-i", "Review it.\nThen /help.[2J"]);
});
