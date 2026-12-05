/** Persistent subagents for a change: the orchestrator's operations, and the relay's two. */
import { Schema } from "effect";

import type {
  SubagentAwaitOutcomeDto,
  SubagentInstanceDto,
  SubagentReplyOverdueDto,
} from "@corvi/contracts/subagents";

import { EXIT } from "../errors.ts";
import { done, inChange } from "./shared.ts";
import { operation } from "./types.ts";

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

const awaitOutcomeLine = (outcome: SubagentAwaitOutcomeDto): string => {
  if (outcome.status !== "ready") {
    return `${outcome.status} ${outcome.id}${outcome.turn === undefined ? "" : ` (turn ${outcome.turn})`}`;
  }
  if (outcome.reason !== "replied") return `ready ${outcome.id} (idle)`;
  const turn = outcome.turn === undefined ? "" : `turn ${outcome.turn}, `;
  return `ready ${outcome.id} (replied ${turn}reply ${outcome.reply ?? "?"})`;
};

/** What to say about a subagent whose turn looks finished without a recorded reply. */
const overdueLine = (id: string, overdue: SubagentReplyOverdueDto): string =>
  `${id}: turn ${overdue.turn} has been waiting since ${overdue.waitingSince} with no recorded reply — ` +
  "its reply may not have reached Corvi, or it is asking a question. Read its pane before you spawn another.";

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
            `${instance.id}\t${instance.presence}\t${instance.interrupted ? "interrupted" : instance.activity}${instance.awaitingReply ? "\treply" : ""}`,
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
        `${value.id}\t${value.presence}\t${value.interrupted ? "interrupted" : value.activity}`,
        value.harnessProfileKey === undefined
          ? unpinnedHarnessProfileLine(value)
          : `harness profile: ${value.harnessProfileKey}${
              value.harnessProfileFrom === undefined ? "" : ` (${value.harnessProfileFrom})`
            }`,
      ].join("\n"),
    );
  },
});

export const subagentCreate = operation({
  name: "subagent.create",
  cliPath: ["subagent", "create"],
  audience: { agent: "subagent" },
  summary: "create a subagent from a profile, open it and send the first message",
  scope: "change",
  parameters: Schema.Struct({
    profile: Schema.NonEmptyString.annotate({
      description:
        "the subagent profile's key, as setup subagent.profile.list prints it (e.g. global:reviewer)",
    }),
    prompt: Schema.optionalKey(Schema.String).annotate({
      description: "the first message, after the profile's own initial prompt",
    }),
    idempotencyKey: IdempotencyKey,
  }),
  cli: { positionals: ["profile"] },
  run: async (context, params) => {
    const instance = await context.client.subagents.create(
      inChange(context),
      { profile: params.profile, ...(params.prompt === undefined ? {} : { prompt: params.prompt }) },
      params.idempotencyKey,
    );
    return done(instance, `created ${instance.id} (message ${instance.messages[0]?.number ?? "?"})`);
  },
});

export const subagentOpen = operation({
  name: "subagent.open",
  cliPath: ["subagent", "open"],
  audience: { agent: "subagent" },
  summary: "open a subagent's window (presence only; never starts work)",
  scope: "change",
  parameters: Schema.Struct({ id: SubagentId }),
  cli: BY_ID,
  run: async (context, params) => {
    const instance = await context.client.subagents.open(inChange(context), params.id);
    return done(instance, `opened ${params.id}`);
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
  cli: { positionals: ["id", "text"], aliases: { subagent: "id" } },
  run: async (context, params) => {
    const message = await context.client.subagents.send(
      inChange(context),
      params.id,
      { text: params.text },
      params.idempotencyKey,
    );
    return done(message, `sent to ${params.id} (message ${message.number})`);
  },
});

export const subagentAwait = operation({
  name: "subagent.await",
  cliPath: ["subagent", "await"],
  audience: { agent: "subagent" },
  summary:
    "block until one (or all) of the subagents can be processed, or one named turn is settled; answers timeout after five minutes",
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
    const result = await context.client.subagents.await(inChange(context), {
      ids: params.ids ?? [],
      ...(params.all === true ? { all: true } : {}),
      ...(params.turn === undefined ? {} : { turn: params.turn }),
    });
    return done(
      result,
      result.outcomes.length === 0
        ? [result.status, ...(result.overdue ?? []).map((late) => overdueLine(late.id, late))].join("\n")
        : result.outcomes.map(awaitOutcomeLine).join("\n"),
      result.status === "lost" || result.status === "interrupted"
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
            overdue === undefined ? "" : `\n${overdueLine(params.id, overdue)}`
          }`
        : `${
            message.inReplyTo === undefined
              ? `reply ${message.number}`
              : `reply ${message.number} (answers turn ${message.inReplyTo})`
          }\n${message.body}`,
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
    idempotencyKey: IdempotencyKey,
  }),
  cli: { positionals: ["id", "text"], aliases: { subagent: "id" } },
  run: async (context, params) => {
    const message = await context.client.subagents.turn(
      inChange(context),
      params.id,
      { text: params.text, ...(params.inReplyTo === undefined ? {} : { inReplyTo: params.inReplyTo }) },
      params.idempotencyKey,
    );
    return done(message, `relayed turn ${message.number}`);
  },
});

export const SUBAGENT_OPERATIONS = [
  subagentList,
  subagentShow,
  subagentCreate,
  subagentOpen,
  subagentClose,
  subagentSend,
  subagentAwait,
  subagentResult,
  subagentNext,
  subagentTurn,
] as const;
