import { expect, test } from "bun:test";

import {
  heartbeatMs,
  isSessionConversation,
  lastAnswerText,
  lastStepIndex,
  numbered,
  sessionTitle,
  shouldPublish,
  stateAfter,
  statusArgs,
  stopEndOf,
  stoppedIdle,
  turnArgs,
  userRequestOf,
} from "../src/agent-state.ts";

const jsonl = (...steps: readonly unknown[]): string => steps.map((step) => JSON.stringify(step)).join("\n");

test("a model call is working, an idle stop is waiting, and a stop with work in flight is still working", () => {
  expect(stateAfter("SessionStart", {})).toEqual({ status: "working" });
  expect(stateAfter("PreInvocation", { invocationNum: 3 })).toEqual({ status: "working" });
  expect(stateAfter("Stop", { fullyIdle: true })).toEqual({ status: "waiting", reason: "done" });
  expect(stateAfter("Stop", { fullyIdle: false })).toEqual({
    status: "working",
    message: "Waiting for background work to finish.",
  });
  // An agy without the field: every stop reads idle, as before it existed.
  expect(stoppedIdle({})).toBe(true);
});

test("the last answer is the last response with text, past steps that only called tools", () => {
  const transcript = jsonl(
    { step_index: 0, type: "USER_INPUT", content: "<USER_REQUEST>\ngo\n</USER_REQUEST>" },
    { step_index: 1, type: "PLANNER_RESPONSE", content: "First." },
    { step_index: 2, type: "PLANNER_RESPONSE", content: "" },
    { step_index: 3, type: "GENERIC", content: "tool output" },
    "not json",
  );
  expect(lastAnswerText(`${transcript}\n{broken`)).toBe("First.");
  expect(lastStepIndex(jsonl({ step_index: 7, type: "PLANNER_RESPONSE" }))).toBe(7);
  expect(lastAnswerText("")).toBe("");
});

test("the title is the first sentence of the first request, without agy's own metadata", () => {
  const request =
    "<USER_REQUEST>\nReview the parser. Then the tests.\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nThe current local time is now.\n</ADDITIONAL_METADATA>";
  expect(userRequestOf(request)).toBe("Review the parser. Then the tests.");
  expect(userRequestOf("plain text")).toBe("plain text");
  expect(userRequestOf("<USER_REQUEST> unclosed")).toBe("<USER_REQUEST> unclosed");
  // A long run of whitespace is read in linear time.
  const spaces = " ".repeat(200_000);
  const started = performance.now();
  expect(userRequestOf(`<USER_REQUEST>${spaces}x${spaces}`)).toBe(`<USER_REQUEST>${spaces}x${spaces}`.trim());
  expect(performance.now() - started).toBeLessThan(1_000);
  expect(
    sessionTitle(
      jsonl(
        { type: "USER_INPUT", content: request },
        { type: "USER_INPUT", content: "<USER_REQUEST>\nLater.\n</USER_REQUEST>" },
      ),
    ),
  ).toBe("Review the parser.");
  expect(sessionTitle(jsonl({ type: "PLANNER_RESPONSE", content: "x" }))).toBeUndefined();
});

test("a state keeps the session's name until a new session starts", () => {
  const first = numbered({ status: "waiting", sessionName: "Fix it." }, undefined, { keepName: true });
  expect(first).toEqual({ seq: 1, status: "waiting", sessionName: "Fix it." });
  expect(numbered({ status: "working" }, first, { keepName: true })).toEqual({
    seq: 2,
    status: "working",
    sessionName: "Fix it.",
  });
  expect(numbered({ status: "working" }, first, { keepName: false })).toEqual({ seq: 2, status: "working" });
});

test("statuses are published under the antigravity name, and the heartbeat repeats only working", () => {
  expect(statusArgs({ status: "waiting", sessionName: "T", message: "M" })).toEqual([
    "status",
    "waiting",
    "--name",
    "antigravity",
    "--session-name",
    "T",
    "--message",
    "M",
  ]);
  expect(statusArgs({ status: "clear" })).toEqual(["status", "clear"]);
  const working = { seq: 4, status: "working" } as const;
  expect(shouldPublish(working, { publishedSeq: 3, publishedAt: 0 }, 1_000, 20_000)).toBe(true);
  expect(shouldPublish(working, { publishedSeq: 4, publishedAt: 0 }, 10_000, 20_000)).toBe(false);
  expect(shouldPublish(working, { publishedSeq: 4, publishedAt: 0 }, 20_000, 20_000)).toBe(true);
  expect(
    shouldPublish({ seq: 4, status: "waiting" }, { publishedSeq: 4, publishedAt: 0 }, 99_000, 20_000),
  ).toBe(false);
  expect(heartbeatMs({})).toBe(20_000);
  expect(heartbeatMs({ CORVI_STATUS_HEARTBEAT_MS: "0" })).toBe(0);
});

test("a stop says how its run ended: on an error it needs the user, and says the error", () => {
  const quota = "transport error (ResourceExhausted, HTTP 429): Individual quota reached. Resets in 1h5m.";
  expect(stopEndOf({ terminationReason: "ERROR", error: quota })).toEqual({ kind: "error", detail: quota });
  // Either field alone is enough, and a normal end or an agy without the fields says nothing.
  expect(stopEndOf({ terminationReason: "ERROR" })).toEqual({ kind: "error" });
  expect(stopEndOf({ terminationReason: "NO_TOOL_CALL", error: " boom " })).toEqual({
    kind: "error",
    detail: "boom",
  });
  expect(stopEndOf({ terminationReason: "USER_CANCELED", error: "" })).toEqual({ kind: "cancelled" });
  expect(stopEndOf({ terminationReason: "NO_TOOL_CALL", error: "" })).toBeUndefined();
  expect(stopEndOf({})).toBeUndefined();

  expect(stateAfter("Stop", { fullyIdle: true, terminationReason: "ERROR", error: quota })).toEqual({
    status: "waiting",
    reason: "input",
    message:
      "The run ended on an error: transport error (ResourceExhausted, HTTP 429): Individual quota reached.",
  });
  expect(stateAfter("Stop", { fullyIdle: true, terminationReason: "ERROR" })).toEqual({
    status: "waiting",
    reason: "input",
    message: "The run ended on an error.",
  });
  // An Esc: waiting, with nothing said about why.
  expect(stateAfter("Stop", { fullyIdle: true, terminationReason: "USER_CANCELED" })).toEqual({
    status: "waiting",
  });
  expect(statusArgs({ status: "waiting", reason: "input", message: "The run ended on an error." })).toEqual([
    "status",
    "waiting",
    "--reason",
    "input",
    "--name",
    "antigravity",
    "--message",
    "The run ended on an error.",
  ]);
  // Only a wait has a reason.
  expect(statusArgs({ status: "working", reason: "done" })).toEqual([
    "status",
    "working",
    "--name",
    "antigravity",
  ]);
});

test("a relayed turn says how its run ended when it did not end by itself", () => {
  const turn = { subagentId: "s-1", conversationId: "c-9", stepIndex: 12 };
  const body = (answer: string, end: Parameters<typeof turnArgs>[0]["end"]): string | undefined =>
    turnArgs({ ...turn, answer, ...(end === undefined ? {} : { end }) }).at(-1);
  expect(body("", { kind: "error", detail: "Individual quota reached." })).toBe(
    "(the run ended on an error, without a reply: Individual quota reached.)",
  );
  expect(body(" ", { kind: "error" })).toBe("(the run ended on an error, without a reply)");
  expect(body("", { kind: "cancelled" })).toBe("(the run was cancelled before it replied)");
  // An answer that was cut short keeps its text and says so.
  expect(body("Half a review.", { kind: "error", detail: "boom" })).toBe(
    "Half a review.\n\n(the run then ended on an error: boom)",
  );
  expect(body("Half a review.", { kind: "cancelled" })).toBe(
    "Half a review.\n\n(the run was then cancelled)",
  );
  expect(body("Done.", undefined)).toBe("Done.");
  // Only an error is a failed turn, with agy's whole text: the reset time is its last sentence.
  const failed = (end: Parameters<typeof turnArgs>[0]["end"]): string | undefined =>
    turnArgs({ ...turn, answer: "", ...(end === undefined ? {} : { end }) }).find((arg) =>
      arg.startsWith("--failed="),
    );
  expect(failed({ kind: "error", detail: "Quota reached. Resets in 1h5m." })).toBe(
    "--failed=Quota reached. Resets in 1h5m.",
  );
  expect(failed({ kind: "error" })).toBe("--failed=agy gave no reason");
  expect(failed({ kind: "cancelled" })).toBeUndefined();
  expect(failed(undefined)).toBeUndefined();
});

test("a relayed turn carries the whole answer, keyed by the conversation and the step it ended at", () => {
  expect(
    turnArgs({ subagentId: "s-1", conversationId: "c-9", stepIndex: 12, answer: "Done.\nDetails." }),
  ).toEqual([
    "subagent",
    "turn",
    "--subagent",
    "s-1",
    "--idempotency-key",
    "agy-c-9-12",
    "--json",
    "--",
    "Done.\nDetails.",
  ]);
  expect(
    turnArgs({ subagentId: "s-1", conversationId: "c-9", stepIndex: undefined, answer: " " }).slice(-2),
  ).toEqual(["--", "(the run ended without a reply)"]);
  // Without the step, no key two turns could share.
  expect(
    turnArgs({ subagentId: "s-1", conversationId: "c-9", stepIndex: undefined, answer: "x" }),
  ).not.toContain("--idempotency-key");
  // A nonce the hook made up keys it: its own retries are recorded once.
  expect(
    turnArgs({ subagentId: "s-1", conversationId: "c-9", stepIndex: undefined, answer: "x", nonce: "n1" }),
  ).toContain("agy-c-9-once-n1");
});

test("only the session's own conversation speaks for it, not one of agy's internal subagents", () => {
  expect(isSessionConversation({ conversationId: "a", rootConversationId: "a" })).toBe(true);
  expect(isSessionConversation({ conversationId: "child", rootConversationId: "a" })).toBe(false);
  expect(isSessionConversation({ conversationId: "a" })).toBe(true);
});

test("an answer belongs to the latest turn: a turn that ended without text has none", () => {
  const transcript = jsonl(
    { step_index: 0, type: "USER_INPUT", content: "<USER_REQUEST>\none\n</USER_REQUEST>" },
    { step_index: 1, type: "PLANNER_RESPONSE", content: "First answer." },
    { step_index: 2, type: "USER_INPUT", content: "<USER_REQUEST>\ntwo\n</USER_REQUEST>" },
    { step_index: 3, type: "PLANNER_RESPONSE", content: "" },
  );
  expect(lastAnswerText(transcript)).toBe("");
});
