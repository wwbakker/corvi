/** Persistent subagents for a change: the orchestrator's operations, and the relay's two. */
import { Schema } from "effect";

import { ago, duration } from "@corvi/contracts/display";
import type { QueuedInDto } from "@corvi/contracts/pools";
import {
  SUBAGENT_AWAIT_DEFAULT_WAIT_SECONDS,
  SUBAGENT_AWAIT_MAX_WAIT_SECONDS,
  SUBAGENT_LONG_POLL_SECONDS,
  type SubagentAwaitOutcomeDto,
  type SubagentAwaitResponseDto,
  type SubagentAwaitStatusDto,
  type SubagentInstanceDto,
  type SubagentPaneStatusDto,
  type SubagentReplyOverdueDto,
  type SubagentWindowEndedDto,
} from "@corvi/contracts/subagents";

import { CliFailure, EXIT } from "../errors.ts";
import {
  done,
  endCause,
  inChange,
  pause,
  placementParameters,
  queuedText,
  runnerOf,
  untilAnswered,
} from "./shared.ts";
import { LinesParameter, screenText } from "./terminal.ts";
import { operation, type Surface } from "./types.ts";

const MessageNumber = Schema.Int.pipe(Schema.check(Schema.isGreaterThan(0)));
const SubagentId = Schema.NonEmptyString.annotate({ description: "the subagent's id, as list prints it" });
const IdempotencyKey = Schema.optionalKey(Schema.String).annotate({
  description: "a key that makes a retried call a no-op: the same key answers the first call's result",
});
/** A subagent named by a positional or by `--subagent <id>`. */
const BY_ID = { positionals: ["id"], aliases: { subagent: "id" } } as const;

/** What decides an unpinned subagent's harness profile at each start, in words. */
const UNPINNED_FROM = {
  profile: "its profile's base",
  change: "the change's selector",
  default: "the settings default",
} as const;

/** An unpinned subagent's harness-profile line: the profile its next start runs in and what
 * decided it, or why that start would be refused. */
const unpinnedHarnessProfileLine = (
  value: Pick<
    SubagentInstanceDto,
    "harness" | "currentHarnessProfileKey" | "currentHarnessProfileFrom" | "currentHarnessProfileProblem"
  >,
): string => {
  if (value.currentHarnessProfileProblem !== undefined)
    return `harness profile: none — its next start will be refused: ${value.currentHarnessProfileProblem}`;
  if (value.currentHarnessProfileKey === undefined)
    return `harness profile: ${value.harness} (the settings default decides)`;
  const from = UNPINNED_FROM[value.currentHarnessProfileFrom ?? "default"];
  return `harness profile: ${value.currentHarnessProfileKey} (not pinned: ${from} decides at each start)`;
};

/** How an interrupted subagent's window ended, and the call that shows why, hedged because the host
 * remembers an end across a server restart and the server forgets the screen: `its window ended at
 * 2026-12-06T16:23:05Z (exit code 1); corvi subagent screen rev-1 shows its last screen`. The time and
 * the cause are each left out when the host did not keep them. */
const windowEndedText = (surface: Surface, id: string, ended: SubagentWindowEndedDto): string =>
  `its window ended${ended.at === undefined ? "" : ` at ${ended.at}`}${endCause(ended)}; ` +
  `${surface.invocation(subagentScreen, { id })} shows its last screen, if Corvi still has it`;

const awaitOutcomeLine =
  (surface: Surface, statuses: readonly SubagentAwaitStatusDto[]) =>
  (outcome: SubagentAwaitOutcomeDto): string => {
    if (outcome.status === "failed") {
      const settled = [
        ...(outcome.turn === undefined ? [] : [`turn ${outcome.turn}`]),
        ...(outcome.reply === undefined ? [] : [`reply ${outcome.reply}`]),
      ].join(", ");
      return `failed ${outcome.id}${settled === "" ? "" : ` (${settled})`}: ${outcome.failed ?? "no reason given"} — the turn gave no answer`;
    }
    if (outcome.status !== "ready") {
      const line = `${outcome.status} ${outcome.id}${outcome.turn === undefined ? "" : ` (turn ${outcome.turn})`}`;
      // Lost with a turn is a message no window will deliver: `open` starts the subagent on it.
      if (outcome.status === "lost" && outcome.turn !== undefined) {
        return `${line}: its window is gone; ${surface.invocation(subagentOpen, { id: outcome.id })} delivers what is pending`;
      }
      const ended = statuses.find((status) => status.id === outcome.id)?.windowEnded;
      return outcome.status === "interrupted" && ended !== undefined
        ? `${line}: ${windowEndedText(surface, outcome.id, ended)}`
        : line;
    }
    if (outcome.reason !== "replied") return `ready ${outcome.id} (idle)`;
    const turn = outcome.turn === undefined ? "" : `turn ${outcome.turn}, `;
    return `ready ${outcome.id} (replied ${turn}reply ${outcome.reply ?? "?"})`;
  };

/** When a turn was sent, and how long ago: ` (sent 2026-12-05T21:03:12Z, 12m ago)`; no age for a
 * moment that does not read as one, nothing at all without a moment. */
const sentAt = (turnAt: string | undefined): string => {
  if (turnAt === undefined || turnAt === "") return "";
  const age = ago(turnAt);
  return ` (sent ${turnAt}${age === "" ? "" : `, ${age}`})`;
};

/** What a subagent's pane last said about itself: `its pane reported working 40s ago: Running the
 * tests.` — how a slow agent is told from one that stopped reporting. A pane blocked on a prompt
 * says so. */
const paneLine = (pane: SubagentPaneStatusDto): string => {
  const state = pane.blocked === true ? "waiting on a prompt of its own" : pane.status;
  const age = pane.at === undefined ? "" : ago(pane.at);
  const message = pane.message === undefined || pane.message === "" ? "" : `: ${pane.message}`;
  return `its pane reported ${state}${age === "" ? "" : ` ${age}`}${message}`;
};

/** One awaited subagent as it stands, for a timeout's answer: `reviewer: working on turn 3 (sent
 * 2026-12-05T21:03:12Z, 12m ago)`, with what its pane last reported when it reported something. */
const statusLine = (surface: Surface, status: SubagentAwaitStatusDto): string => {
  const turn = status.turn === undefined ? "" : ` on turn ${status.turn}${sentAt(status.turnAt)}`;
  const state =
    status.queuedAt !== undefined
      ? status.queued === undefined
        ? `waits for a slot of its worker pool since ${status.queuedAt}`
        : `${queuedText(status.queued)} (asked ${status.queuedAt})`
      : status.interrupted
        ? `interrupted${turn}: ${
            status.windowEnded === undefined
              ? "its window is gone"
              : windowEndedText(surface, status.id, status.windowEnded)
          }; send to continue`
        : status.activity === "working"
          ? `working${turn}`
          : status.failed !== undefined
            ? `failed${turn}: ${status.failed}`
            : status.awaitingReply
              ? `idle, its reply${turn === "" ? "" : ` to turn ${status.turn}`} is parked`
              : `idle${turn}`;
  const closed =
    status.presence === "unknown"
      ? ", window unknown (the terminal host cannot be read)"
      : status.presence === "detached" && !status.interrupted && status.queuedAt === undefined
        ? ", window closed"
        : "";
  const pane = status.pane === undefined ? "" : `; ${paneLine(status.pane)}`;
  return `${status.id}: ${state}${closed}${pane}`;
};

/** The call that waits for the same thing again, as the caller's surface spells it: the
 * subagents, `all` and the turn as they were given. The wait is repeated only when one was asked
 * for: without it the surface's own default applies again, and a check-in (0) repeated would not
 * wait. */
const awaitAgain = (
  surface: Surface,
  params: {
    readonly ids?: readonly string[];
    readonly all?: boolean;
    readonly turn?: number;
    readonly waitSeconds?: number;
  },
): string =>
  surface.invocation(subagentAwait, {
    ...(params.ids === undefined || params.ids.length === 0 ? {} : { ids: params.ids }),
    ...(params.all === true ? { all: true } : {}),
    ...(params.turn === undefined ? {} : { turn: params.turn }),
    ...(params.waitSeconds === undefined || params.waitSeconds === 0
      ? {}
      : { waitSeconds: params.waitSeconds }),
  });

/** The first line of a timeout: how long it waited, and the call that goes on waiting — with the
 * parameter that waits longer, while the wait asked for was short of the most. */
const timeoutHeadline = (
  surface: Surface,
  again: string,
  waitSeconds: number,
  waitedMs: number,
  subagents: readonly SubagentAwaitStatusDto[] | undefined,
): string => {
  if (subagents !== undefined && subagents.length === 0) return "timeout: no subagents to wait for";
  const how =
    waitSeconds === 0 ? "timeout (checked now)" : `timeout after ${duration(Math.round(waitedMs / 1000))}`;
  const longer =
    waitSeconds < SUBAGENT_AWAIT_MAX_WAIT_SECONDS
      ? ` (${surface.names(subagentAwait)("waitSeconds")} sets how long, up to ${SUBAGENT_AWAIT_MAX_WAIT_SECONDS}${surface.longAwaitAdvice})`
      : "";
  return `${how}: nothing settled. Call ${again} again to keep waiting${longer}.`;
};

/** The shortest a request of a long wait takes: a server that ends its park early (a short test
 * horizon) is asked again after this, not in a busy loop. A server too old to report status is
 * not asked again at all. */
const REISSUE_FLOOR_MS = 1000;

/** How a wait ends when the server stayed out of reach until its deadline: not a refusal, and
 * nothing happened to the subagents that Corvi knows of. */
const unreachableFailure = (
  surface: Surface,
  params: Parameters<typeof awaitAgain>[1],
  unreachableMs: number,
): CliFailure =>
  new CliFailure(
    `the server could not be reached for ${duration(Math.max(1, Math.round(unreachableMs / 1000)))}, ` +
      "so Corvi could not tell how the subagents stand; they may well still be working. " +
      `Call ${awaitAgain(surface, params)} again once the server answers.`,
    EXIT.noServer,
  );

/** What to say about a subagent whose turn looks finished without a recorded reply, or whose
 * pane has reported nothing at all since the turn was sent. */
const overdueLine = (surface: Surface, id: string, overdue: SubagentReplyOverdueDto): string => {
  const screen = surface.invocation(subagentScreen, { id });
  const readPane = `Read its pane (${screen})`;
  if ("quietSince" in overdue) {
    return (
      `${id}: turn ${overdue.turn} reported working until ${overdue.quietSince} and has reported nothing since — ` +
      "it may be busy in one long call, or its reports stopped reaching Corvi. " +
      `${readPane}: it shows whether it is still at work. Do not spawn another while it is.`
    );
  }
  return "silentSince" in overdue
    ? `${id}: turn ${overdue.turn} was sent at ${overdue.silentSince} and its agent has reported nothing ` +
        "since — Corvi's extension is likely not loaded in it, so its reply will never arrive" +
        (overdue.cause === undefined ? "" : ` (${overdue.cause})`) +
        `. ${readPane}, then close it and create a new subagent once the extension is fixed.`
    : overdue.blocked === true
      ? `${id}: turn ${overdue.turn} is blocked on a prompt in its pane since ${overdue.waitingSince} — ` +
        `it goes on once the prompt is answered there. Ask the user to answer it (${screen} shows it); do not spawn another.`
      : `${id}: turn ${overdue.turn} has been waiting since ${overdue.waitingSince} with no recorded reply — ` +
        `its reply may not have reached Corvi, or it is asking a question. ${readPane} before you spawn another.`;
};

/** The call that waits for the reply to the message just appended, as the caller's surface spells
 * it: `; await its reply with corvi subagent await rev-1 --turn 3`. The turn to await is that
 * message's number, not a count of turns. Nothing without a number. */
const awaitReplyHint = (surface: Surface, id: string, message: number | undefined): string =>
  message === undefined
    ? ""
    : `; await its reply with ${surface.invocation(subagentAwait, { ids: [id], turn: message })}`;

/** What follows a created or sent-to subagent whose window waits: `; it waits for a slot of …`. */
const waitsText = (queued: QueuedInDto | undefined): string =>
  queued === undefined ? "" : `; it ${queuedText(queued)}`;

/** What a subagent is doing, in one word. */
const stateWord = (
  instance: Pick<SubagentInstanceDto, "interrupted" | "failed" | "activity" | "queuedAt">,
): "queued" | "interrupted" | "failed" | "idle" | "working" =>
  instance.queuedAt !== undefined
    ? "queued"
    : instance.interrupted
      ? "interrupted"
      : instance.failed !== undefined
        ? "failed"
        : instance.activity;

export const subagentList = operation({
  name: "subagent.list",
  cliPath: ["subagent", "list"],
  audience: { agent: "subagent" },
  summary: "the change's subagents and their state",
  scope: "change",
  parameters: Schema.Struct({}),
  run: async (context) => {
    const instances = await context.client.subagents.list(inChange(context));
    return done(
      instances,
      instances
        .map(
          (instance) =>
            `${instance.id}\t${instance.presence}\t${stateWord(instance)}${instance.awaitingReply ? "\treply" : ""}${instance.failed === undefined ? "" : `\t${instance.failed}`}`,
        )
        .join("\n"),
    );
  },
});

export const subagentShow = operation({
  name: "subagent.show",
  cliPath: ["subagent", "show"],
  audience: { agent: "subagent" },
  summary: "one subagent",
  scope: "change",
  parameters: Schema.Struct({ id: SubagentId }),
  cli: BY_ID,
  run: async (context, params) => {
    const value = await context.client.subagents.read(inChange(context), params.id);
    return done(
      value,
      [
        `${value.id}\t${value.presence}\t${stateWord(value)}`,
        ...(value.failed === undefined ? [] : [`its latest turn failed: ${value.failed}`]),
        value.harnessProfileKey === undefined
          ? unpinnedHarnessProfileLine(value)
          : `harness profile: ${value.harnessProfileKey}${
              value.harnessProfileFrom === undefined ? "" : ` (${value.harnessProfileFrom})`
            }`,
        ...(value.pane === undefined ? [] : [paneLine(value.pane)]),
        ...(value.windowEnded === undefined
          ? []
          : [windowEndedText(context.surface, value.id, value.windowEnded)]),
        ...(value.replyOverdue === undefined
          ? []
          : [overdueLine(context.surface, value.id, value.replyOverdue)]),
      ].join("\n"),
    );
  },
});

export const subagentScreen = operation({
  name: "subagent.screen",
  cliPath: ["subagent", "screen"],
  audience: { agent: "subagent" },
  summary: "what a subagent's pane shows now, as text, or last showed when its window ended",
  scope: "change",
  parameters: Schema.Struct({ id: SubagentId, lines: LinesParameter }),
  cli: BY_ID,
  run: async (context, params) => {
    const value = await context.client.subagents.screen(
      inChange(context),
      params.id,
      params.lines === undefined ? {} : { lines: params.lines },
    );
    return done(value, screenText(value));
  },
});

export const subagentCreate = operation({
  name: "subagent.create",
  cliPath: ["subagent", "create"],
  audience: { agent: "subagent" },
  summary:
    "create a subagent from a profile, open it and send the first message; it waits when its worker pool is full",
  scope: "change",
  parameters: Schema.Struct({
    profile: Schema.NonEmptyString.annotate({
      description:
        "the subagent profile's key, as setup subagent.profile.list prints it (e.g. workspace:reviewer)",
    }),
    prompt: Schema.optionalKey(Schema.String).annotate({
      description: "the first message, after the profile's own initial prompt",
    }),
    ...placementParameters,
    idempotencyKey: IdempotencyKey,
  }),
  cli: { positionals: ["profile"] },
  run: async (context, params) => {
    const runner = runnerOf(params);
    const instance = await context.client.subagents.create(
      inChange(context),
      {
        profile: params.profile,
        ...(params.prompt === undefined ? {} : { prompt: params.prompt }),
        ...(runner === undefined ? {} : { runner }),
        queue: true,
      },
      params.idempotencyKey,
    );
    const first = instance.messages[0]?.number;
    return done(
      instance,
      `created ${instance.id} (message ${first ?? "?"})${waitsText(instance.queued)}${awaitReplyHint(context.surface, instance.id, first)}`,
    );
  },
});

export const subagentOpen = operation({
  name: "subagent.open",
  cliPath: ["subagent", "open"],
  audience: { agent: "subagent" },
  summary: "open a subagent's window; it starts only on a message still waiting for it",
  scope: "change",
  parameters: Schema.Struct({ id: SubagentId }),
  cli: BY_ID,
  run: async (context, params) => {
    const instance = await context.client.subagents.open(inChange(context), params.id, { queue: true });
    return done(
      instance,
      instance.queued === undefined ? `opened ${params.id}` : `${params.id} ${queuedText(instance.queued)}`,
    );
  },
});

export const subagentClose = operation({
  name: "subagent.close",
  cliPath: ["subagent", "close"],
  audience: { agent: "subagent" },
  summary: "close a subagent's window (presence only; never starts work)",
  scope: "change",
  parameters: Schema.Struct({ id: SubagentId }),
  cli: BY_ID,
  run: async (context, params) => {
    const instance = await context.client.subagents.close(inChange(context), params.id);
    return done(instance, `closed ${params.id}`);
  },
});

export const subagentSend = operation({
  name: "subagent.send",
  cliPath: ["subagent", "send"],
  audience: { agent: "subagent" },
  summary: "append a message and deliver it as a turn; answers the message number to await",
  scope: "change",
  parameters: Schema.Struct({
    id: SubagentId,
    text: Schema.NonEmptyString.annotate({ description: "the message to deliver" }),
    idempotencyKey: IdempotencyKey,
  }),
  // `--prompt`, as `create` spells its message, is the same text here.
  cli: { positionals: ["id", "text"], aliases: { subagent: "id", prompt: "text" } },
  run: async (context, params) => {
    const message = await context.client.subagents.send(
      inChange(context),
      params.id,
      { text: params.text, queue: true },
      params.idempotencyKey,
    );
    return done(
      message,
      `sent to ${params.id} (message ${message.number})${waitsText(message.queued)}${awaitReplyHint(context.surface, params.id, message.number)}`,
    );
  },
});

export const subagentAwait = operation({
  name: "subagent.await",
  cliPath: ["subagent", "await"],
  audience: { agent: "subagent" },
  summary:
    "wait until one (or all) of the subagents can be processed, or one named turn is settled (its reply follows); a timeout lists how each stands",
  scope: "change",
  parameters: Schema.Struct({
    ids: Schema.optionalKey(Schema.Array(SubagentId)).annotate({
      description: "the subagents to wait for (none: every subagent of the change)",
    }),
    all: Schema.optionalKey(Schema.Boolean).annotate({
      description: "true to wait until all of them can be processed, not just one",
    }),
    any: Schema.optionalKey(Schema.Boolean).annotate({
      description: "true to wait until any one of them can be processed (the default)",
    }),
    turn: Schema.optionalKey(MessageNumber).annotate({
      description:
        "the message number of the turn to wait for, with exactly one subagent (a positive integer)",
    }),
    waitSeconds: Schema.optionalKey(
      Schema.Int.pipe(
        Schema.check(Schema.isGreaterThanOrEqualTo(0)),
        Schema.check(Schema.isLessThanOrEqualTo(SUBAGENT_AWAIT_MAX_WAIT_SECONDS)),
      ),
    ).annotate({
      description: `how long to wait in seconds, 0 to ${SUBAGENT_AWAIT_MAX_WAIT_SECONDS} (0: report how they stand now); ${SUBAGENT_AWAIT_DEFAULT_WAIT_SECONDS} on the command line and ${SUBAGENT_AWAIT_MAX_WAIT_SECONDS} as a tool when not given`,
    }),
  }),
  cli: { positionals: ["ids"], aliases: { subagent: "ids" } },
  check: (params, name) => {
    if (params.all === true && params.any === true) {
      return `subagent await takes ${name("all")} or ${name("any")}, not both`;
    }
    return params.turn !== undefined && ((params.ids ?? []).length !== 1 || params.all === true)
      ? `subagent await ${name("turn")} waits for one named subagent`
      : undefined;
  },
  run: async (context, params) => {
    const waitSeconds = params.waitSeconds ?? context.surface.awaitWaitSeconds;
    // A monotonic clock: a wall clock stepped back would stretch the wait.
    let started = performance.now();
    const began = started;
    const deadline = started + waitSeconds * 1000;
    // A long wait is several requests, each one park at most: the server answers `timeout` at the
    // end of each, and the wait goes on until something settles or the time is up. Each asks for
    // the whole seconds left, rounded, so the wait ends within half a second of its deadline, and
    // what is left after the last park is a check-in (0).
    const cancelled = (): boolean => context.signal?.aborted === true;
    // Each request is asked again while it cannot reach the server, until the deadline
    // (`untilAnswered`): an await only reads, and the subagents go on working meanwhile.
    let ask = 0;
    let result: SubagentAwaitResponseDto;
    for (; ; started = performance.now()) {
      result = await untilAnswered(
        context,
        deadline,
        () => {
          // The request that answers is the one the re-ask floor counts from, not the first try.
          started = performance.now();
          ask = Math.min(
            Math.max(0, Math.round((deadline - performance.now()) / 1000)),
            SUBAGENT_LONG_POLL_SECONDS,
          );
          return context.client.subagents.await(inChange(context), {
            ids: params.ids ?? [],
            ...(params.all === true ? { all: true } : {}),
            ...(params.turn === undefined ? {} : { turn: params.turn }),
            waitSeconds: ask,
            // Parked, the pane's agent holds no active slot: the subagent it waits for may need it.
            ...(context.env.CORVI_SESSION_ID === undefined ? {} : { session: context.env.CORVI_SESSION_ID }),
          });
        },
        (unreachableMs) => unreachableFailure(context.surface, params, unreachableMs),
      );
      // Settled; nothing to wait for (no subagents, or a server that reports no status); the last
      // check-in made; or given up.
      if (result.status !== "timeout" || (result.subagents ?? []).length === 0) break;
      if (ask === 0 || cancelled()) break;
      const now = performance.now();
      const left = deadline - now;
      const floor = REISSUE_FLOOR_MS - (now - started);
      // A park that ended early is asked again only after the floor, and not at all when the
      // floor would use up what is left (within a millisecond: the clock's arithmetic rounds).
      if (left <= Math.max(floor, 0) + 1) break;
      if (floor > 0) await pause(floor, context.signal);
      if (cancelled()) break;
    }
    // A named turn that replied: the reply itself follows, so reading it is not a second call.
    const replied =
      params.turn === undefined
        ? undefined
        : result.outcomes.find((outcome) => outcome.status === "ready" && outcome.reason === "replied");
    const reply =
      replied === undefined
        ? null
        : await context.client.subagents
            .result(inChange(context), replied.id, { turn: params.turn! })
            .catch(() => null);
    return done(
      result,
      result.outcomes.length === 0
        ? [
            result.status === "timeout"
              ? timeoutHeadline(
                  context.surface,
                  awaitAgain(context.surface, params),
                  waitSeconds,
                  performance.now() - began,
                  result.subagents,
                )
              : result.status,
            ...(result.subagents ?? []).map((status) => statusLine(context.surface, status)),
            ...(result.overdue ?? []).map((late) => overdueLine(context.surface, late.id, late)),
          ].join("\n")
        : [
            ...result.outcomes.map(awaitOutcomeLine(context.surface, result.subagents ?? [])),
            ...(reply === null ? [] : [reply.body]),
          ].join("\n"),
      result.status === "lost" || result.status === "interrupted" || result.status === "failed"
        ? EXIT.lost
        : result.status === "timeout"
          ? EXIT.timeout
          : EXIT.ok,
    );
  },
});

export const subagentResult = operation({
  name: "subagent.result",
  cliPath: ["subagent", "result"],
  audience: { agent: "subagent" },
  summary: "the latest subagent message, or the reply to one turn",
  scope: "change",
  parameters: Schema.Struct({
    id: SubagentId,
    turn: Schema.optionalKey(MessageNumber).annotate({
      description: "the message number of the turn whose reply to read (a positive integer)",
    }),
  }),
  cli: BY_ID,
  run: async (context, params) => {
    const turn = params.turn;
    const message = await context.client.subagents.result(
      inChange(context),
      params.id,
      turn === undefined ? undefined : { turn },
    );
    // No reply: say so when the turn looks finished all the same. A view that cannot be read
    // changes nothing about the answer.
    const overdue =
      message === null
        ? await context.client.subagents.read(inChange(context), params.id).then(
            (view) =>
              view.replyOverdue !== undefined && (turn === undefined || turn === view.replyOverdue.turn)
                ? view.replyOverdue
                : undefined,
            () => undefined,
          )
        : undefined;
    return done(
      message,
      message === null
        ? `${turn === undefined ? "(no reply yet)" : `(no reply for turn ${turn} yet)`}${
            overdue === undefined ? "" : `\n${overdueLine(context.surface, params.id, overdue)}`
          }`
        : `${
            message.inReplyTo === undefined
              ? `reply ${message.number}`
              : message.failed === undefined
                ? `reply ${message.number} (answers turn ${message.inReplyTo})`
                : `reply ${message.number} (turn ${message.inReplyTo} failed)`
          }${message.failed === undefined ? "" : `\nfailed, with no answer: ${message.failed}`}\n${message.body}`,
    );
  },
});

export const subagentNext = operation({
  name: "subagent.next",
  cliPath: ["subagent", "next"],
  audience: "integration",
  summary: "the relay: await the next inbound message",
  scope: "change",
  parameters: Schema.Struct({
    id: SubagentId,
    after: Schema.optionalKey(Schema.Int.pipe(Schema.check(Schema.isGreaterThanOrEqualTo(0)))).annotate({
      description: "the last message number already handled",
    }),
  }),
  cli: BY_ID,
  run: async (context, params) => {
    const result = await context.client.subagents.next(inChange(context), params.id, params.after);
    return done(result, result.status, result.status === "interrupted" ? EXIT.lost : EXIT.ok);
  },
});

export const subagentTurn = operation({
  name: "subagent.turn",
  cliPath: ["subagent", "turn"],
  audience: "integration",
  summary: "the relay: post a settled reply, naming the inbound message it answers",
  scope: "change",
  parameters: Schema.Struct({
    id: SubagentId,
    text: Schema.String.annotate({ description: "the settled reply's text" }),
    inReplyTo: Schema.optionalKey(MessageNumber).annotate({
      description: "the message number of the inbound message it answers (a positive integer)",
    }),
    failed: Schema.optionalKey(Schema.String).annotate({
      description: "the turn failed, and this is why (one line): the text is then not an answer",
    }),
    idempotencyKey: IdempotencyKey,
  }),
  cli: { positionals: ["id", "text"], aliases: { subagent: "id" } },
  run: async (context, params) => {
    const message = await context.client.subagents.turn(
      inChange(context),
      params.id,
      {
        text: params.text,
        ...(params.inReplyTo === undefined ? {} : { inReplyTo: params.inReplyTo }),
        ...(params.failed === undefined ? {} : { failed: params.failed }),
      },
      params.idempotencyKey,
    );
    return done(message, `relayed turn ${message.number}`);
  },
});

export const SUBAGENT_OPERATIONS = [
  subagentList,
  subagentShow,
  subagentScreen,
  subagentCreate,
  subagentOpen,
  subagentClose,
  subagentSend,
  subagentAwait,
  subagentResult,
  subagentNext,
  subagentTurn,
] as const;
