/** The pure half of subagent instances: number and name the message files, render and parse them,
 * and derive the view from a record, the live window, and the conversation.
 *
 * The stored shapes themselves are the wire vocabulary (`@corvi/contracts/subagents`) — the
 * server writes them and the client reads them, so there is one schema, not two. Here is what is
 * derived from them.
 *
 * State is derived, never stored, with one exception: whether a turn was in flight cannot be
 * derived after a reboot (the session and the reporter are gone), so `inFlight` is written before a
 * message is delivered and cleared when the reply settles. A claimed turn counts as working even
 * when the reporter's last published status is a stale `waiting`, so `inFlight` wins over the
 * reporter. `interrupted` is exactly "in flight and no live window"; a window that could not be read
 * (presence `unknown`) is not one that is gone.
 *
 * A reply carries `inReplyTo`, the inbound turn it answers, so readiness is judged against the
 * latest inbound turn rather than the latest message: a reply parked for an earlier turn never
 * reads as the completion of a newer one.
 *
 * A reply can say its turn `failed` (a usage limit, an API error): the turn is settled, and there is
 * no answer. A harness may go on with such a turn by itself (Claude Code does when its limit
 * resets), so the failure stands only while the pane is not working, and an answer that still comes
 * takes its place. */
import { Result, Schema } from "effect";

import {
  SubagentRecordSchema,
  type SubagentMessageDto,
  type SubagentPresence,
  type SubagentRecordDto,
  type SubagentRole,
  type SubagentSystemEventDto,
} from "@corvi/contracts/subagents";

export type SubagentMessage = SubagentMessageDto;
export type SubagentRecord = SubagentRecordDto;
export type SubagentSystemEvent = SubagentSystemEventDto;
export type { SubagentPresence, SubagentRole };

/** A record with its messages, as the store and the list answers carry it. */
export type SubagentWithMessages = SubagentRecord & { readonly messages: readonly SubagentMessage[] };

/** What it is doing: a turn in flight (`working`) or settled (`idle`). */
export type SubagentActivity = "idle" | "working";

export type SubagentView = {
  readonly presence: SubagentPresence;
  readonly activity: SubagentActivity;
  /** In flight with no live window: the machine was interrupted mid-turn. */
  readonly interrupted: boolean;
  /** The latest inbound turn is settled: a reply for it is parked for the orchestrator. */
  readonly awaitingReply: boolean;
  /** Why the latest inbound turn failed, when that is how it settled and the session is not going
   * on with it. Never together with `awaitingReply`. */
  readonly failed?: string;
};

/** The next message the relay has not picked up yet: everything the delivery cursor still holds
 * back. The one predicate `claimInbound` delivers by and the view holds readiness back by — stated
 * once, so the two cannot drift. Assumes messages are number-sorted (`readMessages` sorts them),
 * so the first undelivered inbound is also the lowest. */
export const pendingInbound = (record: SubagentWithMessages): SubagentMessage | undefined =>
  record.messages.find(
    (message) => message.role !== "subagent" && message.number > (record.deliveredThrough ?? 0),
  );

/** The highest numbered inbound message (`role !== "subagent"`), or 0 with none. Takes the max, so
 * it does not depend on the messages being number-sorted. */
export const latestInboundNumber = (messages: readonly SubagentMessage[]): number =>
  messages.reduce(
    (highest, message) => (message.role !== "subagent" ? Math.max(highest, message.number) : highest),
    0,
  );

/** The highest inbound message number a reply answers, counting only replies that name a turn the
 * relay actually handed over (`inReplyTo <= deliveredThrough`). A reply naming a turn that was
 * never delivered — a bogus high number, or one submitted for a turn the cursor never reached —
 * credits nothing, so it cannot pin readiness forever. Takes the max over the credited replies, so
 * it does not depend on the messages being number-sorted. */
export const answeredThrough = (messages: readonly SubagentMessage[], deliveredThrough: number): number =>
  messages.reduce(
    (highest, message) =>
      message.role === "subagent" && message.inReplyTo !== undefined && message.inReplyTo <= deliveredThrough
        ? Math.max(highest, message.inReplyTo)
        : highest,
    0,
  );

/** The highest-numbered subagent reply whose `inReplyTo` names `turn`, or undefined when none has
 * landed. A reply cannot credit a turn the relay never handed over (`turn > deliveredThrough`),
 * mirroring `answeredThrough`: a stray relay must not settle a turn that was never delivered.
 * Takes the max, so it does not depend on the messages being number-sorted. */
export const replyForTurn = (
  messages: readonly SubagentMessage[],
  turn: number,
  deliveredThrough: number,
): SubagentMessage | undefined =>
  turn > deliveredThrough
    ? undefined
    : messages.reduce<SubagentMessage | undefined>(
        (latest, message) =>
          message.role === "subagent" && message.inReplyTo === turn
            ? latest === undefined || message.number > latest.number
              ? message
              : latest
            : latest,
        undefined,
      );

/** The last delivered turn when its reply says it failed: the turn an answer that arrives with
 * nothing in flight belongs to, since the harness went on with it. */
export const failedTurnOf = (record: SubagentWithMessages): number | undefined => {
  const turn = record.deliveredThrough ?? 0;
  return replyForTurn(record.messages, turn, turn)?.failed === undefined ? undefined : turn;
};

/** The longest reason a failed reply keeps: it is read as one line. */
const FAILURE_CAP = 300;

/** Why a turn failed, as a message stores it: one line, never empty. */
export const failureReason = (text: string): string => {
  const line = text.replace(/\s+/g, " ").trim();
  if (line === "") return "the harness gave no reason";
  return line.length > FAILURE_CAP ? `${line.slice(0, FAILURE_CAP - 1).trimEnd()}…` : line;
};

/** Derive the view from a record, whether a live window carries it, and the reporter's status
 * for that window (absent when the reporter has not spoken). An in-flight turn is work even when
 * the reporter's status is a stale `waiting`: the stored claim wins over the reporter. */
export const viewOf = (
  record: SubagentRecord,
  live: { readonly presence: SubagentPresence; readonly agentStatus?: "working" | "waiting" },
  messages: readonly SubagentMessage[],
): SubagentView => {
  const message = latestMessage(messages);
  // A claimed turn is working even when the reporter's last status is stale: `inFlight` is the
  // stored fact that the relay is about to run the turn.
  const working =
    live.presence !== "detached" && (live.agentStatus === "working" || record.inFlight !== undefined);
  // A reply is parked only when the latest inbound turn is settled and nothing newer is pending.
  // `inReplyTo` is credited only for a turn the relay delivered, so an earlier reply (or a bogus
  // high attribution) cannot stand in for the latest turn; `latestInbound` includes the claimed
  // turn because claiming advances the cursor. A reply written before `inReplyTo` existed counts
  // only under the legacy rule: it is the latest message, with nothing pending and nothing in
  // flight.
  const deliveredThrough = record.deliveredThrough ?? 0;
  const pending = pendingInbound({ ...record, messages });
  const latestInbound = latestInboundNumber(messages);
  const attributedTurn = answeredThrough(messages, deliveredThrough);
  const attributed = pending === undefined && latestInbound > 0 && attributedTurn >= latestInbound;
  // The legacy rule counts only an *unattributed* reply: one that names a turn credits it under
  // `attributed`, and a reply naming a turn the relay never delivered (a bogus high number) must
  // not fall back here and be credited anyway.
  const legacy =
    message?.role === "subagent" &&
    message.inReplyTo === undefined &&
    record.inFlight === undefined &&
    pending === undefined;
  const settled = attributed || legacy;
  const failed = !settled
    ? undefined
    : (replyForTurn(messages, latestInbound, deliveredThrough) ?? message)?.failed;
  return {
    presence: live.presence,
    activity: working ? "working" : "idle",
    interrupted: record.inFlight !== undefined && live.presence === "detached",
    awaitingReply: settled && failed === undefined,
    ...(failed === undefined || working ? {} : { failed }),
  };
};

/** How long a pane may report `waiting` with its turn still in flight before the turn's reply
 * reads as overdue. */
export const REPLY_OVERDUE_MS = 60_000;

/** How long a turn may go without any status from its pane before it reads as silent. Longer than
 * the overdue grace: a reporter that is loaded says `working` within seconds of a turn starting,
 * so two minutes of nothing means none is listening. */
export const REPLY_SILENT_MS = 120_000;

/** A turn whose reply looks overdue: the turn, and either when its pane last said it was waiting
 * (`waitingSince`), or — when its pane has reported nothing at all since the turn was sent — when
 * it was sent (`silentSince`), or — when it reported `working` during the turn and then stopped —
 * when it last reported (`quietSince`). A silent turn most often means the agent runs without
 * Corvi's extension, so nothing will ever report its reply; `cause` names what was found wrong,
 * when a caller could tell. A quiet one has a reporter that worked: its agent may be busy in one
 * long call, or its reports stopped reaching the server. */
export type ReplyOverdue =
  | { readonly turn: number; readonly waitingSince: string; readonly blocked?: true }
  | { readonly turn: number; readonly silentSince: string; readonly cause?: string }
  | { readonly turn: number; readonly quietSince: string };

/** Whether a turn's reply looks overdue: the turn is still in flight — only its reply settles it —
 * while its live pane has said it is waiting, since after the turn was sent, for longer than
 * `graceMs`. Most often the agent finished the turn and its reply did not reach Corvi; it can also
 * be a turn that asks a question. Either way the pane is where the answer is, and the orchestrator
 * should look there before it gives up on the subagent. A pane whose reporter says it waits on a
 * prompt of its own (`blocked`, a permission prompt) is named at once, without the grace, as
 * `blocked`: nothing is lost, and the turn goes on when the prompt is answered. A `waiting` from
 * before the turn was sent is the previous turn's, and says nothing about this one.
 *
 * A pane that has reported no status at all since the turn was sent, for longer than `silentMs`
 * after the turn could last have started (sent, handed over, or the window opened), is silent:
 * whatever the agent did, nothing in it reports to Corvi. Only what the server can still know is
 * judged: `reportsSince` is when its status store began (a restart forgets every status), and
 * silence is counted from then at the earliest. A pane that did report during the turn, and whose
 * last report has since gone stale (`agentReportedAt` without a presented `agentStatus`: a
 * `working` whose heartbeat stopped arriving), is not silent but quiet, once `silentMs` has passed
 * since that report. */
export const replyOverdueOf = (
  record: {
    readonly inFlight?: number;
    readonly messages: readonly SubagentMessage[];
    readonly log?: readonly { readonly kind: string; readonly at: string; readonly note?: string }[];
  },
  live: {
    readonly presence: SubagentPresence;
    readonly agentStatus?: "working" | "waiting";
    readonly agentStatusAt?: string;
    readonly agentBlocked?: boolean;
    /** When the pane last reported anything, presented or not (a stale `working` is not). */
    readonly agentReportedAt?: string;
    /** When the store of reported statuses began: nothing reported before it is known. */
    readonly reportsSince?: number;
  },
  now: number,
  graceMs: number = REPLY_OVERDUE_MS,
  silentMs: number = REPLY_SILENT_MS,
): ReplyOverdue | undefined => {
  const turn = record.inFlight;
  if (turn === undefined || live.presence !== "attached") return undefined;
  const sentAt = record.messages.find((message) => message.number === turn)?.at;
  const sent = Date.parse(sentAt ?? "");
  if (!Number.isFinite(sent)) return undefined;
  // When the agent could last have started on the turn: the message queued, the turn handed over,
  // or the window (re)opened — whichever came last. A status from before then is the previous
  // turn's (or the previous window's), and a message queued while the subagent was closed is not
  // overdue the moment its window opens.
  const started = Math.max(
    sent,
    ...(record.log ?? [])
      .filter(
        (entry) =>
          entry.kind === "opened" || (entry.kind === "turn_started" && entry.note === `message ${turn}`),
      )
      .map((entry) => Date.parse(entry.at))
      .filter(Number.isFinite),
  );
  const since = live.agentStatusAt === undefined ? NaN : Date.parse(live.agentStatusAt);
  // Nothing reported since the turn started — no status at all, or only an older one: silent,
  // once the grace is up. A status without a time cannot be placed, so it is not judged.
  const silent = live.agentStatus === undefined || (Number.isFinite(since) && since < started);
  if (silent) {
    const reported = live.agentReportedAt === undefined ? NaN : Date.parse(live.agentReportedAt);
    if (live.agentStatus === undefined && Number.isFinite(reported) && reported >= started)
      return now - reported < silentMs ? undefined : { turn, quietSince: new Date(reported).toISOString() };
    const judgedFrom = Math.max(started, live.reportsSince ?? started);
    return now - judgedFrom < silentMs ? undefined : { turn, silentSince: new Date(started).toISOString() };
  }
  if (!Number.isFinite(since)) return undefined;
  if (live.agentStatus !== "waiting") return undefined;
  const waitingSince = live.agentStatusAt as string;
  if (live.agentBlocked === true) return { turn, waitingSince, blocked: true };
  return now - since < graceMs ? undefined : { turn, waitingSince };
};

export const latestMessage = (messages: readonly SubagentMessage[]): SubagentMessage | undefined =>
  [...messages].sort((left, right) => left.number - right.number).at(-1);

/** One await target's decision from state alone: ready, failed, lost, interrupted, or `undefined` to keep
 * waiting. `turn` is the inbound turn the outcome concerns. */
export type AwaitDecision =
  | {
      readonly status: "ready";
      readonly reason: "replied" | "idle";
      readonly turn?: number;
      readonly reply?: number;
    }
  | {
      readonly status: "failed";
      readonly turn?: number;
      readonly reply?: number;
      readonly failed: string;
    }
  | { readonly status: "lost"; readonly turn?: number }
  | { readonly status: "interrupted"; readonly turn: number };

/** Decide one target's await outcome from its state, or undefined to keep waiting. The order is
 * the contract:
 *
 * 1. an explicit `turn` whose reply is on disk — a fact, not a wait — wins over an interrupted or
 *    lost window, so `await --turn n` retrieves an earlier reply while newer work continues;
 * 2. an in-flight turn with no live window is interrupted, labelled with the turn actually claimed;
 * 3. pending work whose start waits for a slot of its pool (`queuedAt`) keeps waiting, and pending
 *    work with no live window otherwise — closed, or gone with the machine or the terminal host
 *    while the record still names it — is lost, labelled with the pending inbound the wait is
 *    stuck on;
 * 4. the default target (no `turn`) is ready when the latest inbound turn is settled — a parked
 *    reply, or idle with nothing still to deliver.
 *
 * A reply that says its turn failed answers `failed` where an answer would be `ready` — unless the
 * pane is working with nothing newer in flight: the session is going on with that turn, and the wait
 * goes on for its answer.
 *
 * A window that could not be read (`unknown`) is neither live nor gone: only a reply on disk settles
 * the wait, and anything else is left to a read that succeeds.
 *
 * The pending-message hold-back is what keeps `send` (or a create's first prompt) followed by
 * `await` from answering before the relay has picked the message up. */
export const awaitDecisionOf = (
  record: SubagentWithMessages,
  live: { readonly presence: SubagentPresence; readonly agentStatus?: "working" | "waiting" },
  turn?: number,
): AwaitDecision | undefined => {
  const deliveredThrough = record.deliveredThrough ?? 0;
  // A reply on disk is a fact, not a wait: an explicit target settles before the arms that answer
  // interrupted or lost for newer work.
  if (turn !== undefined) {
    const reply = replyForTurn(record.messages, turn, deliveredThrough);
    if (reply?.failed !== undefined) {
      // Unread, the session may be going on with it too.
      if (live.presence === "unknown") return undefined;
      const goingOn =
        live.presence === "attached" &&
        live.agentStatus === "working" &&
        record.inFlight === undefined &&
        failedTurnOf(record) === turn;
      if (goingOn) return undefined;
      return { status: "failed", turn, reply: reply.number, failed: reply.failed };
    }
    if (reply !== undefined) {
      return { status: "ready", reason: "replied", turn, reply: reply.number };
    }
  }
  // In flight with no live window: the machine was interrupted mid-turn. The turn named is the
  // one actually claimed, never a newer pending message.
  if (record.inFlight !== undefined && live.presence === "detached") {
    return { status: "interrupted", turn: record.inFlight };
  }
  const pending = pendingInbound(record);
  // No live window can deliver what is still pending: the lost answer, read from the state so a
  // close before the subscription cannot be waited out to the horizon. Presence decides, never the
  // stored `window`: after a reboot or a host restart the record still names the old window, and a
  // window just opened is live before its id is written. The turn named is the pending inbound the
  // wait is stuck on.
  // One that waits for a slot of its pool has no window yet, and will get one.
  if (pending !== undefined && live.presence === "detached" && record.queuedAt !== undefined)
    return undefined;
  if (pending !== undefined && live.presence === "detached") {
    return { status: "lost", turn: pending.number };
  }
  if (turn === undefined) {
    const latestInbound = latestInboundNumber(record.messages);
    const withTarget = latestInbound > 0 ? { turn: latestInbound } : {};
    const view = viewOf(record, live, record.messages);
    // Without the window, only an answer on disk settles it: idle and failed both read the pane.
    if (live.presence === "unknown" && !view.awaitingReply) return undefined;
    // Ready is what lets the orchestrator process: a reply is parked, or the subagent is idle with
    // nothing of the orchestrator's still to be delivered.
    if (view.awaitingReply || view.failed !== undefined) {
      // The reply for the target turn, or the latest unattributed reply under the legacy rule
      // (the one the view credits).
      const latest = latestMessage(record.messages);
      const reply =
        replyForTurn(record.messages, latestInbound, deliveredThrough) ??
        (latest?.role === "subagent" ? latest : undefined);
      const settledBy = { ...withTarget, ...(reply === undefined ? {} : { reply: reply.number }) };
      return view.failed === undefined
        ? { status: "ready", reason: "replied", ...settledBy }
        : { status: "failed", ...settledBy, failed: view.failed };
    }
    if (view.activity === "idle" && pending === undefined) {
      return { status: "ready", reason: "idle", ...withTarget };
    }
  }
  return undefined;
};

/** The next message number: one past the highest already on disk. */
export const nextNumber = (messages: readonly SubagentMessage[]): number =>
  messages.reduce((highest, message) => Math.max(highest, message.number), 0) + 1;

/** The zero-padded prefix of a message file: `007`. */
export const messagePrefix = (number: number): string => String(number).padStart(3, "0");

export const messageFileName = (number: number, role: SubagentRole): string =>
  `${messagePrefix(number)}-${role}.md`;

/** The filename back to a number and role, or undefined for a name that is not a message. A
 * zero-numbered file (`0-subagent.md`) is not one: the store writes 1-based, zero-padded names. */
export const messageFileOf = (
  name: string,
): { readonly number: number; readonly role: SubagentRole } | undefined => {
  const match = /^(\d+)-(orchestrator|user|subagent)\.md$/.exec(name);
  if (!match) return undefined;
  const number = Number(match[1]);
  if (number < 1) return undefined;
  return { number, role: match[2] as SubagentRole };
};

/** One message as a file: YAML frontmatter (`from`, `at`, optional `pane`, `key`, `in_reply_to`,
 * `failed`) and the body. */
export const renderMessage = (message: SubagentMessage): string => {
  const lines = [`from: ${message.role}`, `at: ${message.at}`];
  if (message.pane !== undefined) lines.push(`pane: ${message.pane}`);
  if (message.key !== undefined) lines.push(`key: ${message.key}`);
  if (message.inReplyTo !== undefined) lines.push(`in_reply_to: ${message.inReplyTo}`);
  if (message.failed !== undefined) lines.push(`failed: ${failureReason(message.failed)}`);
  return `---\n${lines.join("\n")}\n---\n${message.body}\n`;
};

/** Parse one message file. Total: a damaged file is a reason, not a throw. The number is not the
 * file's to carry — a message number is positive, and the caller sets it from the filename. */
export const parseMessage = (
  text: string,
): Result.Result<Omit<SubagentMessage, "number">, readonly string[]> => {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n([\s\S]*))?$/.exec(text);
  if (!match) return Result.fail(["missing or unparseable frontmatter"]);
  const fields: Record<string, string> = {};
  for (const line of (match[1] ?? "").split("\n")) {
    const at = line.indexOf(":");
    if (at === -1) continue;
    fields[line.slice(0, at).trim()] = line.slice(at + 1).trim();
  }
  const role = fields["from"];
  if (role !== "orchestrator" && role !== "user" && role !== "subagent") {
    return Result.fail(["from: must be orchestrator, user or subagent"]);
  }
  if (!fields["at"]) return Result.fail(["at: required"]);
  // Only a plain positive message number attributes. Anything else — an empty value, `0x10`,
  // `-3`, `1.5` — is absent and falls to the legacy rule rather than becoming a number, so a
  // damaged file cannot credit a turn it does not name.
  const inReplyToRaw = fields["in_reply_to"];
  const inReplyTo =
    inReplyToRaw !== undefined && /^\d+$/.test(inReplyToRaw) && Number(inReplyToRaw) >= 1
      ? Number(inReplyToRaw)
      : undefined;
  return Result.succeed({
    role,
    at: fields["at"] ?? "",
    body: (match[2] ?? "").trim(),
    ...(fields["pane"] ? { pane: fields["pane"] } : {}),
    ...(fields["key"] ? { key: fields["key"] } : {}),
    ...(inReplyTo === undefined ? {} : { inReplyTo }),
    ...(fields["failed"] ? { failed: fields["failed"] } : {}),
  });
};

/** Parse a `session.json` record. Total; a record from a newer Corvi still reads what it can. */
export const parseRecord = (text: string): Result.Result<SubagentRecord, readonly string[]> => {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return Result.fail(["session.json is not JSON"]);
  }
  try {
    return Result.succeed(Schema.decodeUnknownSync(SubagentRecordSchema)(json));
  } catch (error) {
    return Result.fail([error instanceof Error ? error.message : String(error)]);
  }
};

export const renderRecord = (record: SubagentRecord & { readonly messages?: unknown }): string => {
  // Messages live in their own files; a caller that spread a record with messages must not write
  // them into `session.json`.
  const { messages: _messages, ...rest } = record;
  return JSON.stringify(rest, null, 2) + "\n";
};
