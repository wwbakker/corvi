import { expect, test } from "bun:test";

import { inboxLoop, inboxOfSession, type InboxExecResult, type InboxHarness } from "../src/inbox.ts";

/**
 * The inbox loop a pi (or opencode) extension runs in a pane of a change: it asks Corvi for the notice and submits it as a turn. The loop is the same file in both
 * integrations (`tests/integration/app/relayParity.test.ts`), so it is tested once, here.
 */

const answer = (value: unknown): InboxExecResult => ({ code: 0, stdout: JSON.stringify(value), stderr: "" });

/** A harness whose CLI answers from a script, stopping the loop when the script runs out. */
const scripted = (
  script: readonly InboxExecResult[],
  overrides: Partial<InboxHarness> = {},
): {
  readonly harness: InboxHarness;
  readonly calls: string[][];
  readonly submitted: string[];
  readonly slept: number[];
  readonly logged: string[];
} => {
  const controller = new AbortController();
  const calls: string[][] = [];
  const submitted: string[] = [];
  const slept: number[] = [];
  const logged: string[] = [];
  let index = 0;
  const harness: InboxHarness = {
    exec: async (args) => {
      calls.push([...args]);
      const result = script[index];
      index += 1;
      if (result === undefined) {
        controller.abort();
        return answer({ status: "none" });
      }
      return result;
    },
    submit: (text) => {
      submitted.push(text);
    },
    sleep: async (ms) => {
      slept.push(ms);
    },
    signal: controller.signal,
    log: (message) => logged.push(message),
    random: () => 1,
    ...overrides,
  };
  return { harness, calls, submitted, slept, logged };
};

test("the loop runs in every pane of a change, wherever its questions go, and never in a subagent's", () => {
  const pane = { CORVI_CHANGE_ID: "PROJ-1", CORVI_SESSION_ID: "pane-1" };
  expect(inboxOfSession(pane)).toBe(true);
  expect(inboxOfSession({ ...pane, CORVI_QUESTIONS: "corvi" })).toBe(true);
  expect(inboxOfSession({ ...pane, CORVI_QUESTIONS: "harness" })).toBe(true);
  // A project has no inbox.
  expect(inboxOfSession({ CORVI_SESSION_ID: "pane-1" })).toBe(false);
  expect(inboxOfSession({ CORVI_CHANGE_ID: "PROJ-1" })).toBe(false);
  expect(inboxOfSession({ ...pane, CORVI_SUBAGENT_ID: "reviewer-1" })).toBe(false);
});

test("a notice is submitted as a turn, and nothing yet is asked for again", async () => {
  const run = scripted([
    answer({ status: "none" }),
    answer({ status: "notice", text: "Inbox: 1 unread answer from the user." }),
    answer({ status: "none" }),
  ]);
  await inboxLoop(run.harness);
  expect(run.submitted).toEqual(["Inbox: 1 unread answer from the user."]);
  expect(run.calls.every((call) => call.join(" ") === "inbox next --json")).toBe(true);
  expect(run.slept).toEqual([]);
});

test("a failed call backs off, growing, and is logged once until a call succeeds", async () => {
  const failed: InboxExecResult = { code: 1, stdout: "", stderr: "no server answered\n" };
  const run = scripted([
    failed,
    failed,
    { code: 0, stdout: "not json", stderr: "" },
    answer({ status: "none" }),
    failed,
  ]);
  await inboxLoop(run.harness);
  // With the jitter pinned to its top: 1s, 2s, 4s, and from 1s again after the call that worked.
  expect(run.slept).toEqual([1000, 2000, 4000, 1000]);
  expect(run.logged).toEqual([
    "corvi inbox next exited 1: no server answered",
    "corvi inbox next exited 1: no server answered",
  ]);
  expect(run.submitted).toEqual([]);
});

test("a notice that fails to submit is logged and the loop goes on", async () => {
  const run = scripted(
    [answer({ status: "notice", text: "one" }), answer({ status: "notice", text: "two" })],
    {
      submit: (text) => {
        if (text === "one") throw new Error("no session");
      },
    },
  );
  await inboxLoop(run.harness);
  expect(run.logged).toEqual(["submitting the inbox notice failed: no session"]);
  expect(run.calls).toHaveLength(3);
});

test("stopping the loop ends a parked call without submitting what it answers late", async () => {
  const controller = new AbortController();
  const submitted: string[] = [];
  let release: (result: InboxExecResult) => void = () => {};
  const loop = inboxLoop({
    exec: () =>
      new Promise<InboxExecResult>((resolve) => {
        release = resolve;
      }),
    submit: (text) => {
      submitted.push(text);
    },
    sleep: async () => {},
    signal: controller.signal,
  });
  controller.abort();
  await loop;
  release(answer({ status: "notice", text: "late" }));
  expect(submitted).toEqual([]);
});
