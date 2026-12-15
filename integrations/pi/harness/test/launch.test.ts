import { expect, test } from "bun:test";

import { pi } from "../src/node/index.ts";

const startOf = pi.subagent.launch;

test("pi is launched with the session id, name, model and thinking level", () => {
  const launch = startOf({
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
  const launch = startOf({
    sessionId: "s",
    label: "L",
    cwd: "/c",
  });
  expect(launch.args).toEqual(["--session-id", "s", "--name", "L"]);
});

test("pi's launch has no agy-style interactive first message", () => {
  expect(startOf({ sessionId: "s", label: "L", cwd: "/c", prompt: "go" }).args).not.toContain("-i");
});
