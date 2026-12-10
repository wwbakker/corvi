import { test, expect } from "bun:test";

import {
  agentSessionOf,
  afterLastAssistant,
  backgroundTasks,
  firstSentence,
  heartbeatMs,
  lastAssistantText,
  numbered,
  resumedAfterPrompt,
  sessionTitle,
  settledTurn,
  shouldPublish,
  startsTurn,
  stateAfter,
  statusArgs,
  turnArgs,
  type ReportedState,
  type StateChange,
} from "../src/agent-state.ts";

const working: ReportedState = { seq: 10, status: "working" };
const waiting: ReportedState = { seq: 11, status: "waiting", message: "Done." };

test("a session starts waiting, a prompt is working, and a stop is done with its answer", () => {
  expect(stateAfter("SessionStart", { source: "startup" }, undefined)).toEqual({ status: "waiting" });
  expect(stateAfter("UserPromptSubmit", { prompt: "go" }, waiting)).toEqual({ status: "working" });
  expect(
    stateAfter("Stop", { last_assistant_message: "All done. The tests pass.\n\nMore detail." }, working),
  ).toEqual({ status: "waiting", reason: "done", message: "All done." });
  // A stop without the field says nothing here; the hook falls back to the transcript.
  expect(stateAfter("Stop", {}, working)).toEqual({ status: "waiting", reason: "done" });
  // A failed turn will not go on by itself: it needs you, it is not done.
  expect(stateAfter("StopFailure", { error: "rate_limit" }, working)).toEqual({
    status: "waiting",
    reason: "input",
  });
  expect(stateAfter("StopFailure", { last_assistant_message: "You've hit your limit" }, working)).toEqual({
    status: "waiting",
    reason: "input",
    message: "You've hit your limit",
  });
  expect(stateAfter("SessionEnd", { reason: "exit" }, waiting)).toEqual({ status: "clear" });
});

test("a stop that left background work running is still working, and says on what", () => {
  const shell = { id: "b1", type: "shell", status: "running", description: "Run the test suite. Then more." };
  const agent = { id: "a2", type: "subagent", status: "pending", description: "Review the diff" };
  expect(
    stateAfter("Stop", { last_assistant_message: "Started the tests.", background_tasks: [shell] }, working),
  ).toEqual({ status: "working", message: "Waiting on 1 background task: Run the test suite." });
  expect(stateAfter("Stop", { background_tasks: [shell, agent] }, working)).toEqual({
    status: "working",
    message: "Waiting on 2 background tasks: Run the test suite.",
  });
  // Nothing in flight, or only scheduled wake-ups: the turn is done.
  const done: StateChange = { status: "waiting", reason: "done", message: "All done." };
  const input = { last_assistant_message: "All done." };
  expect(stateAfter("Stop", { ...input, background_tasks: [] }, working)).toEqual(done);
  expect(
    stateAfter(
      "Stop",
      { ...input, background_tasks: [], session_crons: [{ id: "c1", schedule: "*/5 * * * *" }] },
      working,
    ),
  ).toEqual(done);
  // An entry of an unknown shape still counts: in flight is what the field means.
  expect(backgroundTasks({ background_tasks: [{}] })).toEqual([{ type: "task", description: "" }]);
  expect(backgroundTasks({ background_tasks: "none" })).toEqual([]);
});

test("a new turn in the transcript is a user entry that opens a turn, not a local command's output", () => {
  const line = (entry: unknown): string => `${JSON.stringify(entry)}\n`;
  const notification = line({
    type: "user",
    message: { role: "user", content: "<task-notification>…</task-notification>" },
    turnOrigin: "task_notification",
    turnPosition: { promptIndex: 2, turnIndex: 3 },
  });
  const command = line({
    type: "user",
    message: { role: "user", content: "<command-name>/config</command-name>" },
  });
  const housekeeping = line({ type: "attachment", attachment: { type: "hook_success" } });
  expect(startsTurn(notification)).toBe(true);
  expect(startsTurn(housekeeping + command)).toBe(false);
  expect(startsTurn(`${housekeeping}{ half a li`)).toBe(false);
  expect(startsTurn("")).toBe(false);

  const answer = line({ type: "assistant", message: { content: [{ type: "text", text: "Done." }] } });
  const text = answer + housekeeping + answer + housekeeping;
  expect(afterLastAssistant(text)).toBe(answer.length * 2 + housekeeping.length);
  expect(afterLastAssistant(housekeeping)).toBeUndefined();
  // A byte offset, not a character one: the reporter seeks the file with it.
  const accented = line({
    type: "assistant",
    message: { content: [{ type: "text", text: "Klaar — één." }] },
  });
  expect(afterLastAssistant(accented + housekeeping)).toBe(Buffer.byteLength(accented));
});

test("a permission prompt blocks on you, needing your input, and a tool call that finishes is working again", () => {
  const asked = stateAfter(
    "Notification",
    { notification_type: "permission_prompt", message: "Claude needs your permission to use Bash" },
    working,
  );
  expect(asked).toEqual({
    status: "waiting",
    reason: "input",
    message: "Claude needs your permission to use Bash",
    blocked: true,
  });
  expect(
    stateAfter("Notification", { notification_type: "elicitation_dialog", message: "Pick one" }, working),
  ).toMatchObject({ status: "waiting", reason: "input" });
  const blocked = { seq: 12, status: "waiting" as const, blocked: true };
  expect(stateAfter("PostToolUse", {}, blocked)).toEqual({ status: "working" });
  expect(stateAfter("PostToolUseFailure", {}, blocked)).toEqual({ status: "working" });
  expect(stateAfter("ElicitationResult", {}, blocked)).toEqual({ status: "working" });
  // Mid-turn, a finished tool call changes nothing: no rewrite, no publish.
  expect(stateAfter("PostToolUse", {}, working)).toBeUndefined();
});

test("an approved prompt is seen as a new child of Claude, not its long-lived ones", () => {
  const atPrompt = new Set([100, 200]);
  expect(resumedAfterPrompt(atPrompt, [100, 200])).toBe(false);
  expect(resumedAfterPrompt(atPrompt, [100])).toBe(false);
  expect(resumedAfterPrompt(atPrompt, [100, 200, 300])).toBe(true);
});

test("an idle reminder or an unknown notification changes nothing", () => {
  expect(stateAfter("Notification", { notification_type: "idle_prompt", message: "waiting" }, waiting)).toBe(
    undefined,
  );
  expect(stateAfter("Notification", { notification_type: "auth_success" }, waiting)).toBeUndefined();
  expect(stateAfter("Notification", "not an object", waiting)).toBeUndefined();
});

test("each write is numbered after the last, and keeps the session's name unless the session is new", () => {
  expect(numbered({ status: "working" }, undefined, { keepName: true })).toEqual({
    seq: 1,
    status: "working",
  });
  const named = { seq: 7, status: "waiting" as const, sessionName: "Fix the build" };
  expect(numbered({ status: "working" }, named, { keepName: true })).toEqual({
    seq: 8,
    status: "working",
    sessionName: "Fix the build",
  });
  expect(numbered({ status: "waiting" }, named, { keepName: false })).toEqual({ seq: 8, status: "waiting" });
  expect(numbered({ status: "waiting", sessionName: "New" }, named, { keepName: true }).sessionName).toBe(
    "New",
  );
});

test("a state keeps Claude's session id until another session starts", () => {
  expect(agentSessionOf({ session_id: "c-1" })).toBe("c-1");
  expect(agentSessionOf({ session_id: "" })).toBeUndefined();
  expect(agentSessionOf("not an object")).toBeUndefined();
  const open = { seq: 1, status: "waiting" as const, agentSession: "c-1" };
  // The reporter's own writes (an approved prompt, a turn that woke by itself) name no session.
  expect(numbered({ status: "working" }, open, { keepName: true }).agentSession).toBe("c-1");
  expect(numbered({ status: "waiting", agentSession: "c-2" }, open, { keepName: false }).agentSession).toBe(
    "c-2",
  );
  expect(numbered({ status: "clear" }, open, { keepName: false })).not.toHaveProperty("agentSession");
  expect(statusArgs({ status: "waiting", agentSession: "c-1" })).toEqual([
    "status",
    "waiting",
    "--name",
    "claude",
    "--agent-session",
    "c-1",
  ]);
});

test("the session's title is the name you gave it, else the latest generated one", () => {
  const line = (entry: unknown): string => JSON.stringify(entry);
  const generated = [
    line({ type: "ai-title", aiTitle: "First guess" }),
    line({ type: "ai-title", aiTitle: "Fix  the\nbuild" }),
  ].join("\n");
  expect(sessionTitle(generated)).toBe("Fix the build");
  expect(
    sessionTitle(
      `${generated}\n${line({ type: "custom-title", customTitle: "Mine" })}\n${line({ type: "ai-title", aiTitle: "Later" })}`,
    ),
  ).toBe("Mine");
  expect(sessionTitle(line({ type: "user", message: {} }))).toBeUndefined();
});

test("the reporter publishes a new state once, and repeats only a working one as the heartbeat", () => {
  const memory = { publishedSeq: 0, publishedAt: 0 };
  expect(shouldPublish(undefined, memory, 0, 20_000)).toBe(false);
  expect(shouldPublish(working, memory, 0, 20_000)).toBe(true);
  const published = { publishedSeq: working.seq, publishedAt: 1_000 };
  expect(shouldPublish(working, published, 20_999, 20_000)).toBe(false);
  expect(shouldPublish(working, published, 21_000, 20_000)).toBe(true);
  // Disabled heartbeat, or a waiting state: nothing to repeat.
  expect(shouldPublish(working, published, 99_000, 0)).toBe(false);
  const settled = { publishedSeq: waiting.seq, publishedAt: 1_000 };
  expect(shouldPublish(waiting, settled, 99_000, 20_000)).toBe(false);
});

test("the heartbeat interval defaults to 20 s and takes the shared override", () => {
  expect(heartbeatMs({})).toBe(20_000);
  expect(heartbeatMs({ CORVI_STATUS_HEARTBEAT_MS: "0" })).toBe(0);
  expect(heartbeatMs({ CORVI_STATUS_HEARTBEAT_MS: "500" })).toBe(500);
  expect(heartbeatMs({ CORVI_STATUS_HEARTBEAT_MS: "soon" })).toBe(20_000);
});

test("corvi status is called as the protocol names it", () => {
  expect(statusArgs({ status: "working" })).toEqual(["status", "working", "--name", "claude"]);
  expect(statusArgs({ status: "waiting", message: "Done." })).toEqual([
    "status",
    "waiting",
    "--name",
    "claude",
    "--message",
    "Done.",
  ]);
  expect(statusArgs({ status: "working", sessionName: "Fix the build" })).toEqual([
    "status",
    "working",
    "--name",
    "claude",
    "--session-name",
    "Fix the build",
  ]);
  expect(statusArgs({ status: "clear", message: "ignored" })).toEqual(["status", "clear"]);
  // Why it waits rides with waiting only; a prompt that is open says so too, and Corvi then types
  // nothing into it.
  expect(statusArgs({ status: "waiting", reason: "input", message: "Allow Bash?", blocked: true })).toEqual([
    "status",
    "waiting",
    "--reason",
    "input",
    "--name",
    "claude",
    "--message",
    "Allow Bash?",
    "--blocked",
  ]);
  expect(statusArgs({ status: "working", reason: "done", blocked: true })).toEqual([
    "status",
    "working",
    "--name",
    "claude",
  ]);
});

test("a numbered state keeps why it waits, and only while it waits", () => {
  expect(numbered({ status: "waiting", reason: "done" }, working, { keepName: true })).toMatchObject({
    status: "waiting",
    reason: "done",
  });
  expect(numbered({ status: "working", reason: "input" }, waiting, { keepName: true })).not.toHaveProperty(
    "reason",
  );
});

test("a numbered state keeps the children at a prompt only while it is blocked on one", () => {
  expect(
    numbered({ status: "waiting", blocked: true, childrenAtPrompt: [10, 11] }, working, { keepName: true }),
  ).toMatchObject({ blocked: true, childrenAtPrompt: [10, 11] });
  expect(
    numbered({ status: "working", childrenAtPrompt: [10, 11] }, waiting, { keepName: true }),
  ).not.toHaveProperty("childrenAtPrompt");
});

test("the last answer is found in a transcript, skipping tool calls and unreadable lines", () => {
  const transcript = [
    JSON.stringify({ type: "user", message: { role: "user", content: "hi" } }),
    JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "First answer." }] } }),
    "{ not json",
    JSON.stringify({
      type: "assistant",
      message: {
        content: [
          { type: "thinking", thinking: "hm" },
          { type: "text", text: "Second answer." },
        ],
      },
    }),
    JSON.stringify({
      type: "assistant",
      message: { content: [{ type: "tool_use", name: "Bash", input: {} }] },
    }),
    "",
  ].join("\n");
  expect(lastAssistantText(transcript)).toBe("Second answer.");
  expect(lastAssistantText("")).toBe("");
});

test("the first sentence is one line, and a long one is cut and marked", () => {
  expect(firstSentence("  Hello\n there. Rest.")).toBe("Hello there.");
  expect(firstSentence("x".repeat(300))).toHaveLength(180);
  expect(firstSentence("x".repeat(300)).endsWith("…")).toBe(true);
});

test("a subagent's stop settles its turn with the answer, keyed by the session and the last entry", () => {
  const transcript = [
    JSON.stringify({ type: "user", uuid: "u1", message: { content: "go" } }),
    JSON.stringify({
      type: "assistant",
      uuid: "a1",
      message: { content: [{ type: "text", text: "From the file." }] },
    }),
    JSON.stringify({ type: "system", uuid: "s1" }),
  ].join("\n");
  const input = { session_id: "abc", last_assistant_message: "Done." };
  expect(settledTurn("Stop", input, transcript)).toEqual({ answer: "Done.", key: "claude-stop-abc-s1" });
  // Without the answer in the input, the transcript's last answer.
  expect(settledTurn("Stop", { session_id: "abc" }, transcript)?.answer).toBe("From the file.");
  // No key without a session or an entry to name the turn.
  expect(settledTurn("Stop", { last_assistant_message: "Done." }, transcript)).toEqual({ answer: "Done." });
  expect(settledTurn("Stop", input, "")).toEqual({ answer: "Done." });
});

test("an artifact watch is not work in flight: a stop that leaves only one is waiting", () => {
  const working = { seq: 1, status: "working" as const };
  const watch = {
    type: "monitor",
    description:
      "live updates for artifact https://claude.ai/artifact/0b1c2d3e-0000-4000-8000-000000000000 (auto-armed on publish)",
  };
  const shell = { type: "shell", description: "Run the test suite." };
  expect(backgroundTasks({ background_tasks: [watch] })).toEqual([]);
  expect(
    stateAfter("Stop", { last_assistant_message: "Published it.", background_tasks: [watch] }, working),
  ).toEqual({
    status: "waiting",
    reason: "done",
    message: "Published it.",
  });
  // Real work beside it still counts, and only that is named.
  expect(stateAfter("Stop", { background_tasks: [watch, shell] }, working)).toEqual({
    status: "working",
    message: "Waiting on 1 background task: Run the test suite.",
  });
  // However it was armed, it is the same watch.
  expect(
    backgroundTasks({
      background_tasks: [
        { type: "monitor", description: "live updates for artifact https://x (watch requested)" },
      ],
    }),
  ).toEqual([]);
  // A subagent's turn that leaves only a watch has settled: its reply is relayed.
  expect(
    settledTurn("Stop", { last_assistant_message: "Published it.", background_tasks: [watch] }, ""),
  ).toBeDefined();
});

test("a stop that left background work has not settled, and only stops settle a turn", () => {
  const busy = {
    session_id: "abc",
    last_assistant_message: "Started.",
    background_tasks: [{ type: "shell" }],
  };
  expect(settledTurn("Stop", busy, "")).toBeUndefined();
  expect(settledTurn("Notification", { session_id: "abc" }, "")).toBeUndefined();
  expect(settledTurn("SessionEnd", { session_id: "abc" }, "")).toBeUndefined();
});

test("a failed turn settles with its error, never an earlier turn's answer", () => {
  const earlier = JSON.stringify({ type: "assistant", uuid: "a1", message: { content: "Old answer." } });
  expect(settledTurn("StopFailure", { session_id: "abc", error: "rate_limit" }, earlier)).toEqual({
    answer: "(the turn failed: rate_limit)",
    failed: "rate_limit",
    key: "claude-failure-abc-a1",
  });
  expect(settledTurn("StopFailure", {}, "")).toEqual({
    answer: "(the turn failed)",
    failed: "Claude Code gave no reason",
  });
  // A usage limit, as Claude Code 2.1.337 gives it: its own line says when the limit resets.
  const limit = "You've hit your 5-hour limit. Resets 11:40pm (Europe/Amsterdam)";
  const turn = settledTurn("StopFailure", { error: "rate_limit", last_assistant_message: limit }, "");
  expect(turn).toEqual({ answer: `(the turn failed: ${limit})`, failed: limit });
  expect(turnArgs("rev-1", turn!)).toContain(`--failed=${limit}`);
});

test("corvi subagent turn is called with the key, and an empty reply still settles", () => {
  expect(turnArgs("rev-1", { answer: "--help me", key: "k" })).toEqual([
    "subagent",
    "turn",
    "--subagent",
    "rev-1",
    "--idempotency-key",
    "k",
    "--json",
    "--",
    "--help me",
  ]);
  expect(turnArgs("rev-1", { answer: "  " }).at(-1)).toBe("(the run ended without a reply)");
});
