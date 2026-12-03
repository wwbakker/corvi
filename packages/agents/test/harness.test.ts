import { expect, test } from "bun:test";

import { launchOf, typedTurn } from "../src/harness.ts";

test("pi is launched with the session id, name, model and thinking level", () => {
  const launch = launchOf({
    harness: "pi",
    sessionId: "reviewer-123",
    label: "Reviewer",
    cwd: "/c/subagents/reviewer-123",
    model: "zai/glm-5.3-flash",
    effort: "high",
  });
  expect(launch).toEqual({
    command: "pi",
    args: [
      "--session-id",
      "reviewer-123",
      "--name",
      "Reviewer",
      "--model",
      "zai/glm-5.3-flash",
      "--thinking",
      "high",
    ],
  });
});

test("pi omits the model and effort when the profile does not set them", () => {
  const launch = launchOf({ harness: "pi", sessionId: "s", label: "L", cwd: "/c" });
  expect(launch.args).toEqual(["--session-id", "s", "--name", "L"]);
});

test("opencode is launched with --session and --model, and no thinking flag", () => {
  const launch = launchOf({
    harness: "opencode",
    sessionId: "s",
    label: "L",
    cwd: "/c",
    model: "zai/glm-5.3-flash",
    effort: "high",
  });
  expect(launch).toEqual({
    command: "opencode",
    args: ["--standalone", "--session", "s", "--model", "zai/glm-5.3-flash"],
  });
});

test("agy continues its directory's conversation, with that directory trusted for the session", () => {
  expect(
    launchOf({
      harness: "antigravity",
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
    launchOf({ harness: "antigravity", sessionId: "s", label: "L", cwd: "/c", effort: "off" }).args,
  ).toEqual(["--settings", '{"trustedWorkspaces":["/c"]}', "--continue"]);
  // The message to start on goes in at launch, as text only; pi and opencode ask for theirs.
  const prompt = "Review it.\r\nThen /help.\u001b[2J";
  expect(
    launchOf({ harness: "antigravity", sessionId: "s", label: "L", cwd: "/c", prompt }).args.slice(-3),
  ).toEqual(["--continue", "-i", "Review it.\nThen /help.[2J"]);
  expect(launchOf({ harness: "pi", sessionId: "s", label: "L", cwd: "/c", prompt }).args).not.toContain("-i");
});

test("a typed turn clears the input line, pastes the message as text, then submits it", () => {
  expect(typedTurn("Review it.\nThen /help and @file.")).toEqual({
    paste: "\u0015\u001b[200~Review it.\nThen /help and @file.\u001b[201~",
    submit: "\r",
  });
  // Nothing in a message can end the paste early or drive the terminal; newlines and tabs stay.
  expect(typedTurn("a\r\nb\u001b[201~c\td\u0007").paste).toBe("\u0015\u001b[200~a\nb[201~c\td\u001b[201~");
});
