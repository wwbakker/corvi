/** The subagent profile vocabulary on the wire: what the Subagents page lists and edits.
 *
 * A profile is a template for a subagent instance — harness, model, effort and an initial
 * prompt. Like a script or a prompt, it is one Markdown file with YAML frontmatter; the page edits the file
 * itself, so what it sends is the file's text. The profile's own parsed shape is
 * `@corvi/agents/subagent-profile`'s; this file is what the browser and the server share. */
import { QueuedIn } from "./pools.ts";
import { RunnerTarget } from "./runners.ts";
import { Schema } from "effect";

import { Harness } from "./harnessProfiles.ts";
import { ConfigFileSourceSchema } from "./configFiles.ts";

/** A subagent runs one harness (the program: `pi`, `opencode`, `claude` or `antigravity`); the
 * harness profile it is based on decides the environment, and the record pins both. Every harness
 * has a relay that submits an inbound message as a user turn: pi's and opencode's run inside them;
 * for claude and antigravity the server types the message into the pane. */
export { Harness };

/** Where the profile's file was discovered. Built-in files are shipped with Corvi; repository
 * files live in one of the change's checkouts. */
export const SubagentSource = ConfigFileSourceSchema;
export type SubagentSource = typeof SubagentSource.Type;

/** What a change can run, on the wire: discovery's answer (`@corvi/agents/subagent-profile-discovery`) as the
 * CLI reads it. The `key` is what `subagent create` takes (`repository:orders-api:reviewer`).
 * `body` is the profile file's own initial prompt (`SubagentProfile.body`); the create request's
 * `prompt` is a different thing — the orchestrator's task text that fills the `{prompt}` mark
 * in this body, or is appended to it. With no task, the mark takes the await instruction
 * (`AWAIT_INSTRUCTIONS`). A body that does not name the mark is rendered, with the task appended
 * under `## Task` when one is given; a body-less profile — or one that renders to nothing —
 * sends the task (or the instruction, with no task) alone. */
export const SubagentProfileSummarySchema = Schema.Struct({
  key: Schema.String,
  id: Schema.String,
  source: SubagentSource,
  sourceLabel: Schema.optional(Schema.String),
  label: Schema.String,
  /** The harness the profile names (an id: `pi`, `pi-bare`, `opencode`, or one of the user's);
   * absent means the change's subagent default. */
  harness: Schema.optional(Schema.String),
  model: Schema.optional(Schema.String),
  effort: Schema.optional(Schema.String),
  body: Schema.String,
});
export type SubagentProfileSummaryDto = typeof SubagentProfileSummarySchema.Type;

/** The runnable profiles and, as everywhere else, the files that did not make it — with their
 * reasons, never hidden. */
export const SubagentProfilesResponseSchema = Schema.Struct({
  profiles: Schema.Array(SubagentProfileSummarySchema),
  skipped: Schema.Array(Schema.Struct({ key: Schema.String, reasons: Schema.Array(Schema.String) })),
});
export type SubagentProfilesResponseDto = typeof SubagentProfilesResponseSchema.Type;

// --- Instances -------------------------------------------------------------------------------

/** Who a message is from. A turn's reply is always `subagent`; the other two are inbound. */
export const SubagentRole = Schema.Literals(["orchestrator", "user", "subagent"]);
export type SubagentRole = typeof SubagentRole.Type;

/** One entry in an instance's system log. */
export const SubagentSystemEventSchema = Schema.Struct({
  kind: Schema.Literals([
    "created",
    "queued",
    "opened",
    "closed",
    "turn_started",
    "turn_settled",
    "interrupted",
    "continued",
  ]),
  at: Schema.String,
  note: Schema.optional(Schema.String),
});
export type SubagentSystemEventDto = typeof SubagentSystemEventSchema.Type;

/** A message number: a positive safe integer. A message's own `number`, the in-flight claim and a
 * reply's `inReplyTo` are all one, so `0`, negatives, fractions and non-numbers are never valid. */
const MessageNumber = Schema.Int.pipe(Schema.check(Schema.isGreaterThan(0)));

/** Whether a live window carries a subagent. `unknown`: the terminal host could not be read, so
 * nothing is said about its window. */
export const SubagentPresenceSchema = Schema.Literals(["attached", "detached", "unknown"]);
export type SubagentPresence = typeof SubagentPresenceSchema.Type;

/** The delivery cursor: how far the relay has handed inbound messages over. `0` is the legitimate
 * "nothing delivered yet", so the cursor is non-negative where a message number is positive. */
const MessageCursor = Schema.Int.pipe(Schema.check(Schema.isGreaterThanOrEqualTo(0)));

/** The stored record: `session.json`. `deliveredThrough` is the durable delivery cursor `next`
 * reads; `inFlight` is the one thing not derivable after a reboot. */
export const SubagentRecordSchema = Schema.Struct({
  id: Schema.String,
  changeId: Schema.String,
  /** The resolved profile key (`workspace:reviewer`), not its text. */
  profile: Schema.String,
  label: Schema.String,
  /** The harness profile the subagent was created with — pinned only when the profile's own
   * base or the change's selector named one. Absent means the profile's base and the settings
   * default are resolved again at every launch. */
  harnessProfileKey: Schema.optional(Schema.String),
  /** Where the pin came from, so the card and the CLI can say why this profile runs. */
  harnessProfileFrom: Schema.optional(Schema.Literals(["profile", "change"])),
  /** The program (`pi` | `opencode` | `claude` | `antigravity`), pinned always: it decides the launch command. */
  harness: Harness,
  model: Schema.optional(Schema.String),
  effort: Schema.optional(Schema.String),
  /** Where its window is asked to run, over the change's and the settings' own: what its profile
   * says, and what its creator asked over that. Absent means where the change's terminals run. */
  runner: Schema.optional(RunnerTarget),
  createdBy: Schema.Literals(["orchestrator", "user"]),
  createdAt: Schema.String,
  window: Schema.optional(Schema.String),
  deliveredThrough: Schema.optional(MessageCursor),
  inFlight: Schema.optional(MessageNumber),
  /** For a subagent whose turns the server delivers (agy): the window the in-flight turn was
   * delivered to, or `""` while its launch is still starting. A claim whose window is gone never
   * settles on its own, and this is how `send` tells it from a turn still running. */
  inFlightWindow: Schema.optional(Schema.String),
  /** The idempotency key a create was made with, so a retried create returns the same instance
   * rather than minting a second one. */
  createdKey: Schema.optional(Schema.String),
  /** Since when its start waits for a slot of its worker pool. Stored, because a subagent with a
   * message and no window is also what a reboot leaves, and that one does not start by itself. */
  queuedAt: Schema.optional(Schema.String),
  log: Schema.mutable(Schema.Array(SubagentSystemEventSchema)),
});
export type SubagentRecordDto = typeof SubagentRecordSchema.Type;

/** One message, as a file and on the wire. */
export const SubagentMessageSchema = Schema.Struct({
  number: MessageNumber,
  role: SubagentRole,
  at: Schema.String,
  body: Schema.String,
  pane: Schema.optional(Schema.String),
  /** The idempotency key the write was made with: a retried send/turn finds the message again
   * instead of appending a second one. */
  key: Schema.optional(Schema.String),
  /** The inbound message number this reply answers. Absent on a reply written before the field
   * existed; such a reply settles only under the legacy rule (the latest message, nothing newer in
   * the way). */
  inReplyTo: Schema.optional(MessageNumber),
  /** On a reply whose turn failed (a usage limit, an API error): why, in one line, as the harness
   * said it. The body is then not an answer. */
  failed: Schema.optional(Schema.String),
});
export type SubagentMessageDto = typeof SubagentMessageSchema.Type;

/** What a subagent's live pane last reported about itself: working or waiting, when, the message
 * it gave (the first sentence of its last answer, or what it waits on), and whether it waits on a
 * prompt of its own. Absent when the pane has reported nothing, or its last `working` is stale. */
export const SubagentPaneStatusSchema = Schema.Struct({
  status: Schema.Literals(["working", "waiting"]),
  at: Schema.optional(Schema.String),
  message: Schema.optional(Schema.String),
  blocked: Schema.optional(Schema.Boolean),
});
export type SubagentPaneStatusDto = typeof SubagentPaneStatusSchema.Type;

/** How the window of an interrupted subagent ended, as the terminal host still knows it: when,
 * and with which exit code or signal. */
export const SubagentWindowEndedSchema = Schema.Struct({
  at: Schema.optional(Schema.String),
  exitCode: Schema.optional(Schema.Number),
  signal: Schema.optional(Schema.Number),
});
export type SubagentWindowEndedDto = typeof SubagentWindowEndedSchema.Type;

/** A turn whose pane has been waiting with the turn still in flight. `blocked` says the pane
 * waits on a prompt of its own (a permission prompt), so the turn goes on once that is answered. */
const WaitingOverdue = {
  turn: MessageNumber,
  waitingSince: Schema.String,
  blocked: Schema.optional(Schema.Boolean),
};

/** A turn whose pane has reported nothing since it was sent. */
const SilentOverdue = {
  turn: MessageNumber,
  silentSince: Schema.String,
  cause: Schema.optional(Schema.String),
};

/** A turn whose pane reported working while on it, and then stopped reporting: a reporter that
 * works, whose agent is busy in one long call or whose reports stopped reaching the server. */
const QuietOverdue = {
  turn: MessageNumber,
  quietSince: Schema.String,
};

/** A turn whose reply looks overdue: still in flight while its pane has said it is waiting
 * (`waitingSince`) — blocked on a prompt in the pane when `blocked` says so; otherwise, after a
 * while, the reply most likely did not reach Corvi, or the agent asks a question, and the pane
 * shows which — or while its pane has reported nothing at all since the turn
 * was sent (`silentSince`): the agent most likely runs without Corvi's extension, and `cause`
 * names what the server found wrong with it, when it found something — or while its pane, having
 * reported working on the turn, has reported nothing for a while (`quietSince`). */
export const SubagentReplyOverdueSchema = Schema.Union([
  Schema.Struct(WaitingOverdue),
  Schema.Struct(SilentOverdue),
  Schema.Struct(QuietOverdue),
]);
export type SubagentReplyOverdueDto = typeof SubagentReplyOverdueSchema.Type;

/** One instance as the list and show routes answer: the record, the derived view, and the whole
 * conversation. */
export const SubagentInstanceSchema = Schema.Struct({
  id: Schema.String,
  changeId: Schema.String,
  profile: Schema.String,
  label: Schema.String,
  /** The harness profile pinned at creation, when one was chosen rather than defaulted. */
  harnessProfileKey: Schema.optional(Schema.String),
  /** Where the pin came from: the profile's own base, or the change's selector. */
  harnessProfileFrom: Schema.optional(Schema.Literals(["profile", "change"])),
  /** For an instance without a pin, on the page's and the CLI's reads (the power monitor's strict
   * read leaves these out): the harness profile its next start runs in, as the current files
   * decide it, and what decided it — the profile's own base, the change's selector, or the
   * settings default. */
  currentHarnessProfileKey: Schema.optional(Schema.String),
  currentHarnessProfileFrom: Schema.optional(Schema.Literals(["profile", "change", "default"])),
  /** For an instance without a pin whose next start would be refused: why. */
  currentHarnessProfileProblem: Schema.optional(Schema.String),
  harness: Harness,
  model: Schema.optional(Schema.String),
  effort: Schema.optional(Schema.String),
  /** Where its window is asked to run, over the change's and the settings' own: what its profile
   * says, and what its creator asked over that. Absent means where the change's terminals run. */
  runner: Schema.optional(RunnerTarget),
  createdBy: Schema.Literals(["orchestrator", "user"]),
  createdAt: Schema.String,
  presence: SubagentPresenceSchema,
  activity: Schema.Literals(["idle", "working"]),
  interrupted: Schema.Boolean,
  awaitingReply: Schema.Boolean,
  /** Why the latest inbound turn failed, when it did and the session is not going on with it. */
  failed: Schema.optional(Schema.String),
  /** Set when the turn in flight looks finished without a recorded reply, or when its pane has
   * reported nothing at all since the turn started (a silent turn). */
  replyOverdue: Schema.optional(SubagentReplyOverdueSchema),
  /** What the live pane last reported about itself. */
  pane: Schema.optional(SubagentPaneStatusSchema),
  /** For an interrupted subagent: how its window ended, when the terminal host still knows. */
  windowEnded: Schema.optional(SubagentWindowEndedSchema),
  /** Since when its start waits for a slot of its worker pool. */
  queuedAt: Schema.optional(Schema.String),
  /** On the answer that queued it: the pool, and its place there. */
  queued: Schema.optional(QueuedIn),
  /** The window index of the live window, for the page to focus it. Positional and only a
   * fallback: prefer `windowId`/`paneId`, which survive a reorder. */
  windowIndex: Schema.optional(Schema.Number),
  /** The registry window id of the live window: stable across a reorder or a rebuild. */
  windowId: Schema.optional(Schema.String),
  /** The live pane session id to attach the embedded terminal to: stable identity, not an index. */
  paneId: Schema.optional(Schema.String),
  log: Schema.mutable(Schema.Array(SubagentSystemEventSchema)),
  messages: Schema.mutable(Schema.Array(SubagentMessageSchema)),
});
export type SubagentInstanceDto = typeof SubagentInstanceSchema.Type;

export const SubagentListResponseSchema = Schema.Struct({
  instances: Schema.mutable(Schema.Array(SubagentInstanceSchema)),
});
export type SubagentListResponseDto = typeof SubagentListResponseSchema.Type;

/** Create an instance from a profile key, optionally with the orchestrator's task text. `from`
 * records who asked (the CLI's orchestrator by default, the UI's user when the page creates it). */
export const SubagentCreateRequestSchema = Schema.Struct({
  profile: Schema.String,
  prompt: Schema.optional(Schema.String),
  from: Schema.optional(Schema.Literals(["orchestrator", "user"])),
  /** Where the subagent is asked to run, over what its profile says. */
  runner: Schema.optional(RunnerTarget),
  /** Wait for a slot when its pool is full, as work an agent asks for does. Absent, it opens now. */
  queue: Schema.optional(Schema.Boolean),
});
export type SubagentCreateRequestDto = typeof SubagentCreateRequestSchema.Type;

export const SubagentSendRequestSchema = Schema.Struct({
  text: Schema.String,
  from: Schema.optional(Schema.Literals(["orchestrator", "user"])),
  /** When its window has to be opened for this: wait for a slot when its pool is full. */
  queue: Schema.optional(Schema.Boolean),
});
export type SubagentSendRequestDto = typeof SubagentSendRequestSchema.Type;

/** A message as `send` answers it. */
export const SubagentSentSchema = Schema.Struct({
  ...SubagentMessageSchema.fields,
  /** Its window waits for a slot, and the message with it. */
  queued: Schema.optional(QueuedIn),
});
export type SubagentSentDto = typeof SubagentSentSchema.Type;

/** How a subagent's window is opened. */
export const SubagentOpenRequestSchema = Schema.Struct({
  /** Wait for a slot when its pool is full. Absent, it opens now. */
  queue: Schema.optional(Schema.Boolean),
});
export type SubagentOpenRequestDto = typeof SubagentOpenRequestSchema.Type;

/** A settled turn's reply, relayed by the harness extension. */
export const SubagentTurnRequestSchema = Schema.Struct({
  text: Schema.String,
  /** The pane the reply came from, for the forensic trail when two panes claim one identity. */
  pane: Schema.optional(Schema.String),
  /** The inbound message `next` handed over that this settled run answers. The relay echoes the
   * submitted number, so later work cannot be mistaken for this turn's completion. */
  inReplyTo: Schema.optional(MessageNumber),
  /** The turn failed, and this is why: `text` is what there is to read, not an answer. */
  failed: Schema.optional(Schema.String),
});
export type SubagentTurnRequestDto = typeof SubagentTurnRequestSchema.Type;

/** One awaited target's answer. `ready` carries why it is ready, and for `reason: "replied"` the
 * inbound turn and the reply that settled it; `failed` carries the same two and why the turn gave
 * no answer; `lost` and `interrupted` carry the turn they were
 * waiting on when one is known. */
export const SubagentAwaitOutcomeSchema = Schema.Struct({
  id: Schema.String,
  status: Schema.Literals(["ready", "failed", "lost", "interrupted"]),
  /** Why a ready outcome was ready. */
  reason: Schema.optional(Schema.Literals(["replied", "idle"])),
  /** The inbound turn the outcome concerns: the settled turn for `replied` and `failed`, the latest/explicit
   * target for `idle`, the in-flight turn for `interrupted`, the pending turn for `lost`. */
  turn: Schema.optional(MessageNumber),
  /** The reply that settles `turn`, when `reason` is "replied" or the turn failed. */
  reply: Schema.optional(MessageNumber),
  /** Why the turn failed, when `status` is "failed". */
  failed: Schema.optional(Schema.String),
});
export type SubagentAwaitOutcomeDto = typeof SubagentAwaitOutcomeSchema.Type;

/** The longest one long-poll request (`await`, `next`) parks before it answers, in seconds. Below
 * the five minutes Node's `fetch` waits for response headers, so a park is answered rather than
 * cut off. A longer wait is several requests: the caller re-issues. */
export const SUBAGENT_LONG_POLL_SECONDS = 240;

/** The longest `subagent await` may wait, in seconds, over as many requests as it takes: a longer
 * `waitSeconds` is refused. Every harness's MCP timeout for `corvi mcp` is registered above it,
 * so a tool call that waits this long is still answered. */
export const SUBAGENT_AWAIT_MAX_WAIT_SECONDS = 1800;

/** How long `subagent await` waits when it is given no wait, in seconds, on the command line: it
 * fits a foreground shell. The MCP tool waits `SUBAGENT_AWAIT_MAX_WAIT_SECONDS` instead. */
export const SUBAGENT_AWAIT_DEFAULT_WAIT_SECONDS = 300;

/** One awaited subagent as it stands when the await answers: what an orchestrator checks in on. */
export const SubagentAwaitStatusSchema = Schema.Struct({
  id: Schema.String,
  presence: SubagentPresenceSchema,
  activity: Schema.Literals(["idle", "working"]),
  interrupted: Schema.Boolean,
  /** Whether a reply to its latest inbound turn is parked. */
  awaitingReply: Schema.Boolean,
  /** Why its latest inbound turn failed, when it did and the session is not going on with it. */
  failed: Schema.optional(Schema.String),
  /** Its latest inbound turn, and when that message was written; absent before the first. */
  turn: Schema.optional(MessageNumber),
  turnAt: Schema.optional(Schema.String),
  /** What its live pane last reported about itself. */
  pane: Schema.optional(SubagentPaneStatusSchema),
  /** When it is interrupted: how its window ended, when the terminal host still knows. */
  windowEnded: Schema.optional(SubagentWindowEndedSchema),
  /** Since when its start waits for a slot of its worker pool. */
  queuedAt: Schema.optional(Schema.String),
  /** On a `timeout`: where in its pool's queue it stands, when that can be told. */
  queued: Schema.optional(QueuedIn),
});
export type SubagentAwaitStatusDto = typeof SubagentAwaitStatusSchema.Type;

/** What an `await` ended as, per target. `any` returns the one target that settled; `all` returns
 * one outcome per target, with the aggregate `status` ordered `lost` > `interrupted` > `failed` > `ready`;
 * `timeout` returns none, so re-issuing re-derives the already-settled targets from state. */
export const SubagentAwaitResponseSchema = Schema.Struct({
  status: Schema.Literals(["ready", "failed", "lost", "interrupted", "timeout"]),
  outcomes: Schema.Array(SubagentAwaitOutcomeSchema),
  /** Every awaited subagent as it stood when the await answered, in the order awaited. Absent
   * from a server that predates it. */
  subagents: Schema.optional(Schema.Array(SubagentAwaitStatusSchema)),
  /** On a `timeout`: the awaited subagents whose turn in flight looks finished without a recorded
   * reply, is silent (nothing reported since it started), or went quiet (reported working, then
   * nothing), so the caller looks at their panes
   * before it decides they are gone. */
  overdue: Schema.optional(
    Schema.Array(
      Schema.Union([
        Schema.Struct({ id: Schema.String, ...WaitingOverdue }),
        Schema.Struct({ id: Schema.String, ...SilentOverdue }),
        Schema.Struct({ id: Schema.String, ...QuietOverdue }),
      ]),
    ),
  ),
});
export type SubagentAwaitResponseDto = typeof SubagentAwaitResponseSchema.Type;

/** What the extension's `next` got: an inbound message to submit, an interrupted turn to leave
 * alone, or nothing yet (the poll's own deadline). */
export const SubagentNextResponseSchema = Schema.Struct({
  status: Schema.Literals(["message", "interrupted", "none"]),
  message: Schema.optional(SubagentMessageSchema),
});
export type SubagentNextResponseDto = typeof SubagentNextResponseSchema.Type;
