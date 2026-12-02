/** `corvi subagent` command group: list, show, create, open, close, send, await, result, next, turn. */
import type { CorviClient } from "@corvi/client";
import type { SubagentAwaitOutcomeDto, SubagentInstanceDto } from "@corvi/contracts/subagents";
import { boolFlag, stringFlag, type ParsedArgs } from "../args.ts";
import { CliFailure, EXIT } from "../errors.ts";
import { emit, messageNumberFlag, requireChange, type Io } from "./shared.ts";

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

export const turnInReplyTo = (args: ParsedArgs): number | undefined => messageNumberFlag(args, "in-reply-to");

export const awaitTarget = (
  args: ParsedArgs,
): {
  readonly ids: readonly string[];
  readonly mode: "any" | "all";
  readonly turn?: number;
} => {
  const named = stringFlag(args, "subagent");
  const positionalIds = args.positionals.slice(2).filter((one) => one !== "");
  const ids = positionalIds.length > 0 ? positionalIds : named === undefined ? [] : [named];
  const mode = boolFlag(args, "all") ? "all" : "any";
  const turn = messageNumberFlag(args, "turn");
  if (turn !== undefined && (ids.length !== 1 || mode === "all")) {
    throw new CliFailure("subagent await --turn waits for one named subagent", EXIT.usage);
  }
  return { ids, mode, ...(turn === undefined ? {} : { turn }) };
};

const awaitOutcomeLine = (outcome: SubagentAwaitOutcomeDto): string => {
  if (outcome.status !== "ready") {
    return `${outcome.status} ${outcome.id}${outcome.turn === undefined ? "" : ` (turn ${outcome.turn})`}`;
  }
  if (outcome.reason !== "replied") return `ready ${outcome.id} (idle)`;
  const turn = outcome.turn === undefined ? "" : `turn ${outcome.turn}, `;
  return `ready ${outcome.id} (replied ${turn}reply ${outcome.reply ?? "?"})`;
};

export const subagentCommand = async (
  client: CorviClient,
  changeId: string | undefined,
  args: ParsedArgs,
  json: boolean,
  io: Io,
): Promise<number> => {
  const [command, ...rest] = args.positionals.slice(1);
  const id = requireChange(changeId);
  const subId = (position = 0): string => {
    const named = stringFlag(args, "subagent") ?? rest[position];
    if (named === undefined || named === "") {
      throw new CliFailure(
        `${command ?? "this"} needs a subagent id (--subagent <id>, or a positional)`,
        EXIT.usage,
      );
    }
    return named;
  };
  switch (command) {
    case "list": {
      const instances = await client.subagents.list(id);
      emit(io, json, {
        value: instances,
        human: (value) =>
          value
            .map(
              (instance) =>
                `${instance.id}\t${instance.presence}\t${instance.interrupted ? "interrupted" : instance.activity}${instance.awaitingReply ? "\treply" : ""}`,
            )
            .join("\n"),
      });
      return EXIT.ok;
    }
    case "show": {
      const instance = await client.subagents.read(id, subId());
      emit(io, json, {
        value: instance,
        human: (value) =>
          [
            `${value.id}\t${value.presence}\t${value.interrupted ? "interrupted" : value.activity}`,
            value.harnessProfileKey === undefined
              ? unpinnedHarnessProfileLine(value)
              : `harness profile: ${value.harnessProfileKey}${
                  value.harnessProfileFrom === undefined ? "" : ` (${value.harnessProfileFrom})`
                }`,
          ].join("\n"),
      });
      return EXIT.ok;
    }
    case "create": {
      const profile = rest[0];
      if (profile === undefined) throw new CliFailure("subagent create needs a profile key", EXIT.usage);
      const prompt = stringFlag(args, "prompt");
      const instance = await client.subagents.create(
        id,
        { profile, ...(prompt === undefined ? {} : { prompt }) },
        stringFlag(args, "idempotency-key"),
      );
      emit(io, json, {
        value: instance,
        human: (value) => `created ${value.id} (message ${value.messages[0]?.number ?? "?"})`,
      });
      return EXIT.ok;
    }
    case "open":
    case "close": {
      const sub = subId();
      const instance =
        command === "open" ? await client.subagents.open(id, sub) : await client.subagents.close(id, sub);
      emit(io, json, { value: instance, human: () => `${command === "open" ? "opened" : "closed"} ${sub}` });
      return EXIT.ok;
    }
    case "send": {
      const named = stringFlag(args, "subagent");
      const sub = subId();
      const text = named === undefined ? rest[1] : rest[0];
      if (text === undefined || text === "") throw new CliFailure("subagent send needs text", EXIT.usage);
      const message = await client.subagents.send(id, sub, { text }, stringFlag(args, "idempotency-key"));
      emit(io, json, { value: message, human: () => `sent to ${sub} (message ${message.number})` });
      return EXIT.ok;
    }
    case "result": {
      const turn = messageNumberFlag(args, "turn");
      const message = await client.subagents.result(id, subId(), turn === undefined ? undefined : { turn });
      emit(io, json, {
        value: message,
        human: (value) =>
          value === null
            ? turn === undefined
              ? "(no reply yet)"
              : `(no reply for turn ${turn} yet)`
            : `${
                value.inReplyTo === undefined
                  ? `reply ${value.number}`
                  : `reply ${value.number} (answers turn ${value.inReplyTo})`
              }\n${value.body}`,
      });
      return EXIT.ok;
    }
    case "await": {
      const target = awaitTarget(args);
      const result = await client.subagents.await(id, {
        ids: target.ids,
        ...(target.mode === "all" ? { all: true } : {}),
        ...(target.turn === undefined ? {} : { turn: target.turn }),
      });
      emit(io, json, {
        value: result,
        human: (value) =>
          value.outcomes.length === 0 ? value.status : value.outcomes.map(awaitOutcomeLine).join("\n"),
      });
      return result.status === "lost" || result.status === "interrupted"
        ? EXIT.lost
        : result.status === "timeout"
          ? EXIT.timeout
          : EXIT.ok;
    }
    case "next": {
      const afterRaw = stringFlag(args, "after");
      const after = afterRaw === undefined ? undefined : Number(afterRaw);
      const result = await client.subagents.next(id, subId(), Number.isFinite(after) ? after : undefined);
      emit(io, json, { value: result, human: (value) => value.status });
      return result.status === "interrupted" ? EXIT.lost : EXIT.ok;
    }
    case "turn": {
      const named = stringFlag(args, "subagent");
      const sub = named ?? rest[0];
      const text = named === undefined ? rest[1] : rest[0];
      if (sub === undefined || text === undefined) {
        throw new CliFailure("subagent turn needs --subagent <id> and the reply text", EXIT.usage);
      }
      const inReplyTo = turnInReplyTo(args);
      const message = await client.subagents.turn(
        id,
        sub,
        {
          text,
          ...(inReplyTo === undefined ? {} : { inReplyTo }),
        },
        stringFlag(args, "idempotency-key"),
      );
      emit(io, json, { value: message, human: () => `relayed turn ${message.number}` });
      return EXIT.ok;
    }
    default:
      throw new CliFailure(
        command === undefined
          ? "subagent needs a command: list, show, create, open, close, send, await, result, next, turn"
          : `unknown subagent command: ${command}`,
        EXIT.usage,
      );
  }
};
