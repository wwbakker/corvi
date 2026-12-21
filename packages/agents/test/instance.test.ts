import { expect, test } from "bun:test";
import { Result } from "effect";

import {
  answeredThrough,
  awaitDecisionOf,
  failedTurnOf,
  failureReason,
  replyOverdueOf,
  latestInboundNumber,
  latestMessage,
  messageFileOf,
  messageFileName,
  nextNumber,
  parseMessage,
  pendingInbound,
  renderMessage,
  viewOf,
  type SubagentMessage,
  type SubagentRecord,
} from "../src/instance.ts";

const message = (number: number, role: SubagentMessage["role"], body = "x"): SubagentMessage => ({
  number,
  role,
  at: "2026-01-01T00:00:00.000Z",
  body,
});

test("message files name the number and the role, and read back", () => {
  expect(messageFileName(7, "subagent")).toBe("007-subagent.md");
  expect(messageFileOf("007-subagent.md")).toEqual({ number: 7, role: "subagent" });
  expect(messageFileOf("12-orchestrator.md")).toEqual({ number: 12, role: "orchestrator" });
  expect(messageFileOf("notes.md")).toBeUndefined();
  expect(messageFileOf("007-system.md")).toBeUndefined();
  // A zero-numbered file is not a message (the store writes 1-based, zero-padded names).
  expect(messageFileOf("000-subagent.md")).toBeUndefined();
});

test("a message round-trips through its file", () => {
  const original = { ...message(1, "orchestrator", "line one\nline two"), pane: "%3" };
  const parsed = parseMessage(renderMessage(original));
  expect(Result.isSuccess(parsed)).toBe(true);
  if (Result.isSuccess(parsed)) {
    expect({ ...parsed.success, number: 1 }).toEqual(original);
  }
});

test("a reply's inReplyTo round-trips through its file", () => {
  const reply = { ...message(2, "subagent", "the answer"), inReplyTo: 1 };
  const rendered = renderMessage(reply);
  expect(rendered).toContain("in_reply_to: 1");
  const parsed = parseMessage(rendered);
  expect(Result.isSuccess(parsed)).toBe(true);
  if (Result.isSuccess(parsed)) {
    expect({ ...parsed.success, number: 2 }).toEqual(reply);
  }
  // A message without attribution writes no line, and an unattributed file has no field.
  expect(renderMessage(message(1, "orchestrator"))).not.toContain("in_reply_to");
  const legacy = parseMessage(renderMessage(message(2, "subagent")));
  expect(Result.isSuccess(legacy) && legacy.success.inReplyTo).toBeUndefined();
});

test("a malformed in_reply_to is absent, not a number", () => {
  const file = (value: string): string => `---\nfrom: subagent\nat: t\nin_reply_to: ${value}\n---\nbody`;
  const parsedOf = (value: string): number | undefined => {
    const parsed = parseMessage(file(value));
    expect(Result.isSuccess(parsed)).toBe(true);
    return Result.isSuccess(parsed) ? parsed.success.inReplyTo : -1;
  };
  expect(parsedOf("1")).toBe(1);
  // An empty value used to become 0, `0x10` became 16, and `-3` stayed negative; all are absent
  // rather than a number that could credit a turn.
  for (const value of ["", "0", "0x10", "-3", "1.5", "abc"]) {
    expect(parsedOf(value)).toBeUndefined();
  }
});

test("a damaged message file is a reason, not a throw", () => {
  expect(Result.isFailure(parseMessage("no frontmatter"))).toBe(true);
  expect(Result.isFailure(parseMessage("---\nfrom: nobody\nat: t\n---\nbody"))).toBe(true);
  expect(Result.isFailure(parseMessage("---\nfrom: user\n---\nbody"))).toBe(true);
});

test("numbering continues past the highest message", () => {
  expect(nextNumber([])).toBe(1);
  expect(nextNumber([message(1, "user"), message(5, "subagent"), message(2, "user")])).toBe(6);
  expect(latestMessage([message(1, "user"), message(5, "subagent")])?.number).toBe(5);
});

test("the view derives presence, activity and interruption", () => {
  const base: SubagentRecord = {
    id: "s",
    changeId: "c",
    profile: "builtin:reviewer",
    label: "Reviewer",
    harness: "pi",
    createdBy: "orchestrator",
    createdAt: "2026-01-01T00:00:00.000Z",
    log: [],
  };
  // Attached and the reporter says working.
  expect(viewOf(base, { presence: "attached", agentStatus: "working" }, [])).toMatchObject({
    presence: "attached",
    activity: "working",
    interrupted: false,
    awaitingReply: false,
  });
  // A claimed turn is working even while the reporter's last status is a stale waiting.
  expect(
    viewOf({ ...base, inFlight: 1 }, { presence: "attached", agentStatus: "waiting" }, []),
  ).toMatchObject({
    presence: "attached",
    activity: "working",
    interrupted: false,
    awaitingReply: false,
  });
  // In flight with no live window: interrupted.
  expect(viewOf({ ...base, inFlight: 1 }, { presence: "detached" }, [])).toMatchObject({
    presence: "detached",
    interrupted: true,
  });
  // The latest message is the subagent's, and nothing newer is in the way: a reply is waiting.
  expect(
    viewOf(base, { presence: "attached", agentStatus: "waiting" }, [message(2, "subagent")]),
  ).toMatchObject({
    awaitingReply: true,
    activity: "idle",
  });
});

/** A record with no live window, for the view cases. */
const record = (): SubagentRecord => ({
  id: "s",
  changeId: "c",
  profile: "builtin:reviewer",
  label: "Reviewer",
  harness: "pi",
  createdBy: "orchestrator",
  createdAt: "2026-01-01T00:00:00.000Z",
  log: [],
});

const reply = (number: number, inReplyTo?: number): SubagentMessage => ({
  ...message(number, "subagent"),
  ...(inReplyTo === undefined ? {} : { inReplyTo }),
});

const attached = { presence: "attached" } as const;

test("awaitingReply tracks the latest inbound turn, not the latest message", () => {
  // An attributed reply to the latest inbound turn, nothing newer pending: parked.
  expect(
    viewOf({ ...record(), deliveredThrough: 1 }, attached, [message(1, "orchestrator"), reply(2, 1)]),
  ).toMatchObject({ awaitingReply: true });

  // The same when an older inbound turn precedes it: the reply names the latest turn.
  expect(
    viewOf({ ...record(), deliveredThrough: 2 }, attached, [
      message(1, "orchestrator"),
      message(2, "orchestrator"),
      reply(3, 2),
    ]),
  ).toMatchObject({ awaitingReply: true });

  // The reply out-numbers a newer inbound turn, so it is the latest message — but the newer turn
  // is still queued, so nothing makes it settled.
  expect(
    viewOf({ ...record(), deliveredThrough: 1 }, attached, [
      message(1, "orchestrator"),
      message(2, "orchestrator"),
      reply(3, 1),
    ]),
  ).toMatchObject({ awaitingReply: false });

  // The same state once the newer turn is claimed (the reported bug): the reply is the latest
  // message while turn 2 is in flight, and must not read as parked.
  expect(
    viewOf({ ...record(), deliveredThrough: 2, inFlight: 2 }, attached, [
      message(1, "orchestrator"),
      message(2, "orchestrator"),
      reply(3, 1),
    ]),
  ).toMatchObject({ awaitingReply: false, activity: "working" });

  // A reply naming a turn the relay never delivered credits nothing: a bogus high number cannot
  // pin readiness, now or for a later turn.
  expect(
    viewOf({ ...record(), deliveredThrough: 1 }, attached, [message(1, "orchestrator"), reply(2, 9999)]),
  ).toMatchObject({ awaitingReply: false });

  // A legacy reply (no inReplyTo) alone, with nothing pending and nothing in flight: parked.
  expect(
    viewOf({ ...record(), deliveredThrough: 1 }, attached, [message(1, "orchestrator"), reply(2)]),
  ).toMatchObject({ awaitingReply: true });

  // A legacy reply with newer pending work: held back.
  expect(
    viewOf({ ...record(), deliveredThrough: 1 }, attached, [
      message(1, "orchestrator"),
      reply(2),
      message(3, "orchestrator"),
    ]),
  ).toMatchObject({ awaitingReply: false });
});

test("awaitingReply does not depend on the messages being number-sorted", () => {
  // The reply is listed first and out-numbers the inbound: the max-based derivations still see
  // the whole conversation.
  expect(
    viewOf({ ...record(), deliveredThrough: 2 }, attached, [
      reply(3, 2),
      message(2, "orchestrator"),
      message(1, "orchestrator"),
    ]),
  ).toMatchObject({ awaitingReply: true });
  // Unsorted, with the newer inbound still undelivered: held back.
  expect(
    viewOf({ ...record(), deliveredThrough: 1 }, attached, [
      message(2, "orchestrator"),
      reply(3, 1),
      message(1, "orchestrator"),
    ]),
  ).toMatchObject({ awaitingReply: false });
});

test("awaitDecisionOf keeps waiting while the target turn is pending", () => {
  const waiting = {
    ...record(),
    window: "@w",
    deliveredThrough: 0,
    messages: [message(1, "orchestrator")],
  };
  expect(awaitDecisionOf(waiting, attached)).toBeUndefined();
});

test("awaitDecisionOf settles an explicit parked reply before an interrupted newer turn", () => {
  const claimed = {
    ...record(),
    window: "@w",
    deliveredThrough: 2,
    inFlight: 2,
    messages: [message(1, "orchestrator"), message(2, "orchestrator"), reply(3, 1)],
  };
  const detached = { presence: "detached" } as const;
  // The explicit turn's reply is on disk: it wins over the interrupted claim on turn 2.
  expect(awaitDecisionOf(claimed, detached, 1)).toEqual({
    status: "ready",
    reason: "replied",
    turn: 1,
    reply: 3,
  });
  // Without an explicit target, the claim is what interrupts.
  expect(awaitDecisionOf(claimed, detached)).toEqual({ status: "interrupted", turn: 2 });
});

test("awaitDecisionOf labels an interruption with the claimed turn", () => {
  const claimed = {
    ...record(),
    window: "@w",
    deliveredThrough: 2,
    inFlight: 2,
    messages: [message(1, "orchestrator"), message(2, "orchestrator"), message(3, "orchestrator")],
  };
  // Turn 3 is queued but not claimed: the label is the in-flight turn 2, never the latest 3.
  expect(awaitDecisionOf(claimed, { presence: "detached" })).toEqual({ status: "interrupted", turn: 2 });
});

test("awaitDecisionOf calls a closed window with pending work lost, naming the pending turn", () => {
  const gone = {
    ...record(),
    deliveredThrough: 1,
    messages: [message(1, "orchestrator"), message(2, "orchestrator"), message(3, "orchestrator")],
  };
  // The lowest undelivered inbound is 2, not the latest inbound 3.
  expect(awaitDecisionOf(gone, { presence: "detached" })).toEqual({ status: "lost", turn: 2 });
  // A window live before its id is written (an open in progress) is no loss: the wait goes on.
  expect(awaitDecisionOf(gone, attached)).toBeUndefined();
});

test("awaitDecisionOf calls pending work lost when the window the record names is gone (a reboot)", () => {
  const stale = {
    ...record(),
    window: "@before-reboot",
    deliveredThrough: 1,
    messages: [message(1, "orchestrator"), reply(2, 1), message(3, "orchestrator")],
  };
  // The record still names a window, but the host has none: nothing will deliver turn 3.
  expect(awaitDecisionOf(stale, { presence: "detached" })).toEqual({ status: "lost", turn: 3 });
  // While the window lives, the pending turn is a wait.
  expect(awaitDecisionOf(stale, attached)).toBeUndefined();
  // An explicit turn whose reply is on disk still settles first.
  expect(awaitDecisionOf(stale, { presence: "detached" }, 1)).toEqual({
    status: "ready",
    reason: "replied",
    turn: 1,
    reply: 2,
  });
});

test("awaitDecisionOf returns the default target's attributed reply, legacy reply or idle", () => {
  const attributed = {
    ...record(),
    window: "@w",
    deliveredThrough: 1,
    messages: [message(1, "orchestrator"), reply(2, 1)],
  };
  expect(awaitDecisionOf(attributed, attached)).toEqual({
    status: "ready",
    reason: "replied",
    turn: 1,
    reply: 2,
  });

  const legacy = {
    ...record(),
    window: "@w",
    deliveredThrough: 1,
    messages: [message(1, "orchestrator"), reply(2)],
  };
  expect(awaitDecisionOf(legacy, attached)).toEqual({
    status: "ready",
    reason: "replied",
    turn: 1,
    reply: 2,
  });

  const idle = {
    ...record(),
    window: "@w",
    deliveredThrough: 1,
    messages: [message(1, "orchestrator")],
  };
  expect(awaitDecisionOf(idle, attached)).toEqual({ status: "ready", reason: "idle", turn: 1 });
});

test("awaitDecisionOf does not credit a reply to a turn that was never delivered", () => {
  const bogus = {
    ...record(),
    window: "@w",
    deliveredThrough: 1,
    messages: [message(1, "orchestrator"), message(2, "orchestrator"), reply(3, 9999)],
  };
  // Turn 2 is still pending and the stray attribution credits nothing, so the wait continues.
  expect(awaitDecisionOf(bogus, attached)).toBeUndefined();
});

test("awaitDecisionOf's explicit target is gated by the delivery cursor", () => {
  const messages = [message(1, "orchestrator"), message(2, "orchestrator"), reply(3, 2)];
  // The reply names turn 2, but the relay never delivered it: the explicit target keeps waiting
  // even though pending work does not hold an explicit target back.
  expect(
    awaitDecisionOf({ ...record(), window: "@w", deliveredThrough: 1, messages }, attached, 2),
  ).toBeUndefined();
  // Once the cursor reaches turn 2, the same reply settles the explicit target.
  expect(awaitDecisionOf({ ...record(), window: "@w", deliveredThrough: 2, messages }, attached, 2)).toEqual({
    status: "ready",
    reason: "replied",
    turn: 2,
    reply: 3,
  });
});

test("the inbound and answered-through numbers are the highest of each kind", () => {
  expect(latestInboundNumber([])).toBe(0);
  expect(latestInboundNumber([message(1, "orchestrator"), message(4, "subagent")])).toBe(1);
  expect(latestInboundNumber([message(1, "user"), message(5, "orchestrator")])).toBe(5);
  expect(answeredThrough([], 5)).toBe(0);
  expect(answeredThrough([message(1, "orchestrator"), { ...message(2, "subagent"), inReplyTo: 1 }], 1)).toBe(
    1,
  );
  expect(answeredThrough([{ ...message(3, "subagent"), inReplyTo: 2 }], 5)).toBe(2);
  // Only subagent messages attribute; an inbound message's inReplyTo is not a settlement.
  expect(answeredThrough([{ ...message(2, "orchestrator"), inReplyTo: 1 }], 5)).toBe(0);
  // A reply naming a turn the delivery cursor never reached credits nothing and does not raise
  // the max.
  expect(answeredThrough([{ ...message(2, "subagent"), inReplyTo: 9999 }], 1)).toBe(0);
  expect(
    answeredThrough(
      [
        { ...message(4, "subagent"), inReplyTo: 3 },
        { ...message(5, "subagent"), inReplyTo: 1 },
      ],
      2,
    ),
  ).toBe(1);
});

test("pendingInbound is the lowest undelivered inbound message", () => {
  const record: SubagentRecord = {
    id: "s",
    changeId: "c",
    profile: "builtin:reviewer",
    label: "Reviewer",
    harness: "pi",
    createdBy: "orchestrator",
    createdAt: "2026-01-01T00:00:00.000Z",
    log: [],
  };
  expect(pendingInbound({ ...record, messages: [message(1, "orchestrator")] })?.number).toBe(1);
  expect(
    pendingInbound({ ...record, deliveredThrough: 1, messages: [message(1, "orchestrator")] }),
  ).toBeUndefined();
  // A reply is never pending inbound work, however new it is.
  expect(pendingInbound({ ...record, messages: [message(1, "subagent")] })).toBeUndefined();
});

test("replyOverdueOf names a turn in flight whose pane has been waiting since after it was sent, past the grace", () => {
  const now = Date.parse("2026-12-05T14:40:00Z");
  const sent = { number: 3, role: "orchestrator" as const, body: "Review it", at: "2026-12-05T14:20:00Z" };
  const inFlight = { inFlight: 3, messages: [sent] };
  const waiting = {
    presence: "attached",
    agentStatus: "waiting",
    agentStatusAt: "2026-12-05T14:29:22Z",
  } as const;
  expect(replyOverdueOf(inFlight, waiting, now)).toEqual({ turn: 3, waitingSince: "2026-12-05T14:29:22Z" });
  // Inside the grace, settled, working, detached, or with no time to judge by: not overdue.
  expect(replyOverdueOf(inFlight, waiting, now, 60 * 60_000)).toBeUndefined();
  expect(replyOverdueOf({ messages: [sent] }, waiting, now)).toBeUndefined();
  expect(replyOverdueOf(inFlight, { ...waiting, agentStatus: "working" }, now)).toBeUndefined();
  expect(replyOverdueOf(inFlight, { ...waiting, presence: "detached" }, now)).toBeUndefined();
  expect(replyOverdueOf(inFlight, { presence: "attached", agentStatus: "waiting" }, now)).toBeUndefined();
  // A `waiting` from before the turn was sent is the previous turn's: it says nothing about this
  // one, which has been silent since it was sent once the silent grace is up.
  const before = { ...waiting, agentStatusAt: "2026-12-05T14:00:00Z" };
  expect(replyOverdueOf(inFlight, before, now, 60_000, 60 * 60_000)).toBeUndefined();
  expect(replyOverdueOf(inFlight, before, now)).toEqual({ turn: 3, silentSince: "2026-12-05T14:20:00.000Z" });
});

test("replyOverdueOf names a pane blocked on a prompt at once, as blocked", () => {
  const now = Date.parse("2026-12-05T14:29:30Z");
  const sent = { number: 3, role: "orchestrator" as const, body: "Review it", at: "2026-12-05T14:20:00Z" };
  const inFlight = { inFlight: 3, messages: [sent] };
  const blocked = {
    presence: "attached",
    agentStatus: "waiting",
    agentStatusAt: "2026-12-05T14:29:22Z",
    agentBlocked: true,
  } as const;
  // Eight seconds in: well inside the grace a plain `waiting` gets.
  expect(replyOverdueOf(inFlight, { ...blocked, agentBlocked: false }, now)).toBeUndefined();
  expect(replyOverdueOf(inFlight, blocked, now)).toEqual({
    turn: 3,
    waitingSince: "2026-12-05T14:29:22Z",
    blocked: true,
  });
  // A prompt from before the turn was sent is the previous turn's: this turn is silent, not blocked.
  expect(replyOverdueOf(inFlight, { ...blocked, agentStatusAt: "2026-12-05T14:00:00Z" }, now)).toEqual({
    turn: 3,
    silentSince: "2026-12-05T14:20:00.000Z",
  });
  // With nothing in flight there is no turn to hold up.
  expect(replyOverdueOf({ messages: [sent] }, blocked, now)).toBeUndefined();
});

test("replyOverdueOf names a turn silent when its pane has reported nothing since it was sent", () => {
  const sent = { number: 1, role: "orchestrator" as const, body: "Review it", at: "2026-12-06T10:00:00Z" };
  const inFlight = { inFlight: 1, messages: [sent] };
  const attached = { presence: "attached" } as const;
  // agy without Corvi's plugin: no status ever, past the silent grace.
  expect(replyOverdueOf(inFlight, attached, Date.parse("2026-12-06T10:05:00Z"))).toEqual({
    turn: 1,
    silentSince: "2026-12-06T10:00:00.000Z",
  });
  // Queued while the subagent was closed and handed over when its window opened: the silence
  // counts from the opening, not from when the message was queued.
  const reopened = {
    ...inFlight,
    log: [
      { kind: "opened", at: "2026-12-06T10:30:00Z" },
      { kind: "turn_started", at: "2026-12-06T10:30:01Z", note: "message 1" },
    ],
  };
  expect(replyOverdueOf(reopened, attached, Date.parse("2026-12-06T10:31:00Z"))).toBeUndefined();
  expect(replyOverdueOf(reopened, attached, Date.parse("2026-12-06T10:33:00Z"))).toEqual({
    turn: 1,
    silentSince: "2026-12-06T10:30:01.000Z",
  });
  // Another message's turn start says nothing about this one.
  const otherTurn = {
    ...inFlight,
    log: [{ kind: "turn_started", at: "2026-12-06T10:30:00Z", note: "message 7" }],
  };
  expect(replyOverdueOf(otherTurn, attached, Date.parse("2026-12-06T10:31:00Z"))).toEqual({
    turn: 1,
    silentSince: "2026-12-06T10:00:00.000Z",
  });
  // Inside the grace, detached, or settled: not silent.
  expect(replyOverdueOf(inFlight, attached, Date.parse("2026-12-06T10:01:00Z"))).toBeUndefined();
  expect(
    replyOverdueOf(inFlight, { presence: "detached" }, Date.parse("2026-12-06T10:05:00Z")),
  ).toBeUndefined();
  expect(replyOverdueOf({ messages: [sent] }, attached, Date.parse("2026-12-06T10:05:00Z"))).toBeUndefined();
  // A reporter that said `working` after the turn was sent is listening: not silent, not overdue.
  expect(
    replyOverdueOf(
      inFlight,
      { presence: "attached", agentStatus: "working", agentStatusAt: "2026-12-06T10:00:02Z" },
      Date.parse("2026-12-06T10:30:00Z"),
    ),
  ).toBeUndefined();
});

test("replyOverdueOf reads a status from before the turn was handed over as the previous turn's", () => {
  // Turn 2 was queued at 10:01 behind turn 1; turn 1 settled (`waiting`) at 10:05:00 and turn 2 was
  // handed over a second later. That `waiting` says nothing about turn 2.
  const queued = { number: 2, role: "orchestrator" as const, body: "Next", at: "2026-12-06T10:01:00Z" };
  const record = {
    inFlight: 2,
    messages: [queued],
    log: [{ kind: "turn_started", at: "2026-12-06T10:05:01Z", note: "message 2" }],
  };
  const settledBefore = {
    presence: "attached",
    agentStatus: "waiting",
    agentStatusAt: "2026-12-06T10:05:00Z",
  } as const;
  // Never `waiting` overdue on the previous turn's status, however long ago.
  expect(replyOverdueOf(record, settledBefore, Date.parse("2026-12-06T10:06:30Z"))).toBeUndefined();
  // Silent once the silent grace has passed since the turn was handed over.
  expect(replyOverdueOf(record, settledBefore, Date.parse("2026-12-06T10:08:00Z"))).toEqual({
    turn: 2,
    silentSince: "2026-12-06T10:05:01.000Z",
  });
});

const LIMIT = "You've hit your 5-hour limit · resets 11:40pm (Europe/Amsterdam)";
const failedReply = (number: number, inReplyTo: number): SubagentMessage => ({
  ...reply(number, inReplyTo),
  failed: LIMIT,
});

test("why a turn failed round-trips through its file, as one line", () => {
  const parsed = parseMessage(renderMessage(failedReply(2, 1)));
  expect(Result.isSuccess(parsed) && parsed.success.failed).toBe(LIMIT);
  const multiline = parseMessage(renderMessage({ ...reply(2, 1), failed: "boom:\nfrom: user" }));
  expect(Result.isSuccess(multiline) && [multiline.success.role, multiline.success.failed]).toEqual([
    "subagent",
    "boom: from: user",
  ]);
  expect(renderMessage(reply(2, 1))).not.toContain("failed");
  expect(failureReason(" \n ")).toBe("the harness gave no reason");
  expect(failureReason("x".repeat(400))).toHaveLength(300);
});

test("a failed turn is settled as failed, not as a parked reply", () => {
  const failed = {
    ...record(),
    window: "@w",
    deliveredThrough: 1,
    messages: [message(1, "orchestrator"), failedReply(2, 1)],
  };
  const outcome = { status: "failed", turn: 1, reply: 2, failed: LIMIT } as const;
  for (const live of [
    attached,
    { presence: "attached", agentStatus: "waiting" },
    { presence: "detached" },
  ] as const) {
    expect(viewOf(failed, live, failed.messages)).toMatchObject({ awaitingReply: false, failed: LIMIT });
    expect(awaitDecisionOf(failed, live)).toEqual(outcome);
    expect(awaitDecisionOf(failed, live, 1)).toEqual(outcome);
  }
});

test("a session that goes on with its failed turn is waited for, and its answer takes the failure's place", () => {
  const failed = {
    ...record(),
    window: "@w",
    deliveredThrough: 1,
    messages: [message(1, "orchestrator"), failedReply(2, 1)],
  };
  const working = { presence: "attached", agentStatus: "working" } as const;
  expect(viewOf(failed, working, failed.messages)).toEqual({
    presence: "attached",
    activity: "working",
    interrupted: false,
    awaitingReply: false,
  });
  expect(awaitDecisionOf(failed, working)).toBeUndefined();
  expect(awaitDecisionOf(failed, working, 1)).toBeUndefined();
  expect(failedTurnOf(failed)).toBe(1);

  const answered = { ...failed, messages: [...failed.messages, reply(3, 1)] };
  expect(failedTurnOf(answered)).toBeUndefined();
  const ready = { status: "ready", reason: "replied", turn: 1, reply: 3 } as const;
  expect(awaitDecisionOf(answered, attached)).toEqual(ready);
  expect(awaitDecisionOf(answered, attached, 1)).toEqual(ready);

  // Working on a newer turn is not going on with the failed one: that one stays failed.
  const newer = {
    ...failed,
    deliveredThrough: 3,
    inFlight: 3,
    messages: [...failed.messages, message(3, "orchestrator")],
  };
  expect(awaitDecisionOf(newer, working, 1)).toMatchObject({ status: "failed", turn: 1 });
  expect(awaitDecisionOf(newer, working)).toBeUndefined();
});

test("replyOverdueOf names a turn quiet, not silent, when its pane reported working on it and then stopped", () => {
  const sent = { number: 3, role: "orchestrator" as const, body: "Review it", at: "2026-12-11T00:00:00Z" };
  const inFlight = { inFlight: 3, messages: [sent] };
  // pi reported working at 00:01, and its stale `working` is no longer presented.
  const stale = { presence: "attached", agentReportedAt: "2026-12-11T00:01:00Z" } as const;
  // Inside the silent grace after that report: nothing to say yet.
  expect(replyOverdueOf(inFlight, stale, Date.parse("2026-12-11T00:02:30Z"))).toBeUndefined();
  expect(replyOverdueOf(inFlight, stale, Date.parse("2026-12-11T00:10:00Z"))).toEqual({
    turn: 3,
    quietSince: "2026-12-11T00:01:00.000Z",
  });
  // A report from before the turn started is the previous turn's: this one is silent.
  expect(
    replyOverdueOf(
      inFlight,
      { presence: "attached", agentReportedAt: "2026-12-10T23:59:00Z" },
      Date.parse("2026-12-11T00:10:00Z"),
    ),
  ).toEqual({ turn: 3, silentSince: "2026-12-11T00:00:00.000Z" });
});

test("replyOverdueOf counts silence only from when the status store began", () => {
  const sent = { number: 3, role: "orchestrator" as const, body: "Review it", at: "2026-12-11T00:00:00Z" };
  const inFlight = { inFlight: 3, messages: [sent] };
  // The server restarted at 00:09 and forgot every status: a minute later is not two of silence.
  const restarted = { presence: "attached", reportsSince: Date.parse("2026-12-11T00:09:00Z") } as const;
  expect(replyOverdueOf(inFlight, restarted, Date.parse("2026-12-11T00:10:00Z"))).toBeUndefined();
  // Past the grace after the restart, with still nothing reported, it is silent from when it was sent.
  expect(replyOverdueOf(inFlight, restarted, Date.parse("2026-12-11T00:12:00Z"))).toEqual({
    turn: 3,
    silentSince: "2026-12-11T00:00:00.000Z",
  });
});

test("a window that could not be read is unknown: never interrupted, and only a reply on disk settles", () => {
  const unknown = { presence: "unknown" } as const;
  const asked = message(1, "orchestrator");
  const answer = { ...message(2, "subagent"), inReplyTo: 1 };
  const pending = { ...record(), messages: [asked] };
  const inFlight = { ...pending, deliveredThrough: 1, inFlight: 1 };
  const delivered = { ...pending, deliveredThrough: 1 };
  const failed = { ...delivered, messages: [asked, { ...answer, failed: LIMIT }] };
  expect(viewOf(inFlight, unknown, inFlight.messages)).toMatchObject({
    presence: "unknown",
    activity: "working",
    interrupted: false,
  });
  for (const held of [pending, inFlight, delivered, failed]) {
    expect(awaitDecisionOf(held, unknown)).toBeUndefined();
    expect(awaitDecisionOf(held, unknown, 1)).toBeUndefined();
  }
  // Nor is its reply overdue: a pane nobody could read is not a silent one.
  const longAfter = Date.parse(asked.at) + 24 * 60 * 60_000;
  expect(replyOverdueOf(inFlight, { presence: "attached" }, longAfter)).toMatchObject({ turn: 1 });
  expect(replyOverdueOf(inFlight, unknown, longAfter)).toBeUndefined();
  const replied = { ...delivered, messages: [asked, answer] };
  const ready = { status: "ready", reason: "replied", turn: 1, reply: 2 } as const;
  expect(awaitDecisionOf(replied, unknown)).toEqual(ready);
  expect(awaitDecisionOf(replied, unknown, 1)).toEqual(ready);
});
