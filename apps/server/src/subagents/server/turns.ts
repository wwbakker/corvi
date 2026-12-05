/**
 * Turn delivery for a change's subagents: sending a message as a turn, recording what a turn answered, and the long-poll waits for a result or for the subagent to be ready.
 */
import { Effect } from "effect";

import {
  awaitDecisionOf,
  latestInboundNumber,
  replyForTurn,
  type SubagentMessage,
} from "@corvi/agents/instance";
import { turnsTypedIntoPane } from "@corvi/agents/harness";
import { appendMessageAndPatch, claimInbound, listInstances } from "@corvi/agents/node";
import type {
  SubagentAwaitOutcomeDto,
  SubagentNextResponseDto,
  SubagentAwaitResponseDto,
} from "@corvi/contracts/subagents";
import { BadRequestError, NotFoundError } from "@corvi/contracts/errors";
import { announce } from "../../capabilities/bus.ts";
import { changeDir } from "../../change/server/index.ts";
import type { Change } from "@corvi/changes/record";
import { claimIsStale, deliverTyped, markSettled } from "./typed.ts";
import { liveSubagents } from "../../terminals/server/index.ts";
import { notify, subscribe } from "./waiters.ts";
import { now, liveBySubagent, viewInputOf, notFound, replyOverdueFor, requireInstance } from "./instances.ts";
import { changeOwner } from "../../terminals/server/owner.ts";

/** How long an `await`/`next` parks before answering "nothing yet" — the check-in horizon for
 * `await`. The caller re-issues. Read per call, so a test can shorten it. */
const longPollMs = (): number => Number(process.env.CORVI_SUBAGENT_POLL_MS) || 300_000;

/** Append an inbound message and wake `next`. An open `inFlight` — an interrupted turn — is set
 * aside first, with a `continued` entry, so the new message is what the extension receives; this
 * is what the one-click Continue sends. */
export const sendToSubagent = (
  change: Change,
  id: string,
  text: string,
  from: "orchestrator" | "user",
  key?: string,
): Effect.Effect<SubagentMessage, NotFoundError | BadRequestError> =>
  Effect.gen(function* () {
    const instance = yield* requireInstance(change, id);
    const typed = turnsTypedIntoPane(instance.harness);
    // A typed harness's (claude's, agy's) new message waits for the turn in flight to settle, so
    // that turn is still the one its next reply answers — unless its window is gone, when nothing
    // will ever settle it and the new message takes its place, as for any harness. Gone means seen
    // gone: a host that cannot be read says nothing, and leaves the claim alone.
    const stale = typed
      ? yield* liveSubagents(changeOwner(change.id)).pipe(
          Effect.map((live) => claimIsStale(instance, live.get(id))),
          Effect.orElseSucceed(() => false),
        )
      : true;
    const { message } = yield* appendMessageAndPatch(
      changeDir(change),
      id,
      { role: from, body: text, at: now(), ...(key === undefined ? {} : { key }) },
      (record) =>
        record.inFlight === undefined ||
        // The claim judged stale must be the one still there: a window that opened since (a launch
        // claim, or a delivery into it) has a turn of its own.
        (typed &&
          !(
            stale &&
            record.inFlight === instance.inFlight &&
            record.inFlightWindow === instance.inFlightWindow
          ))
          ? { ...record }
          : {
              ...record,
              inFlight: undefined,
              inFlightWindow: undefined,
              log: [...record.log, { kind: "continued", at: now(), note: "a new message arrived" }],
            },
    ).pipe(Effect.mapError((error) => new BadRequestError({ message: error.message })));
    yield* notify(change.id, id, { kind: "inbound", id, message });
    yield* Effect.sync(() => announce("changes"));
    yield* deliverTyped(change, id);
    return message;
  });

/** A settled subagent turn, relayed by the harness extension. Appends the reply — with `inReplyTo`
 * naming the inbound message it answers, when the relay echoed one — and wakes `await` and the UI.
 * It clears `inFlight` only when the reply settles the claimed turn (an unattributed old relay, or
 * a matching `inReplyTo`); a reply for a superseded delivered turn leaves the newer claim alone, so
 * a late turn-1 answer cannot make turn 2 look settled. */
export const recordTurn = (
  change: Change,
  id: string,
  input: {
    readonly text: string;
    readonly key?: string;
    readonly pane?: string;
    readonly inReplyTo?: number;
  },
): Effect.Effect<SubagentMessage, NotFoundError | BadRequestError> =>
  Effect.gen(function* () {
    const instance = yield* requireInstance(change, id);
    const { message, replayed } = yield* appendMessageAndPatch(
      changeDir(change),
      id,
      {
        role: "subagent",
        body: input.text,
        at: now(),
        ...(input.key === undefined ? {} : { key: input.key }),
        ...(input.pane === undefined ? {} : { pane: input.pane }),
        ...(input.inReplyTo === undefined ? {} : { inReplyTo: input.inReplyTo }),
        // A typed harness's hook cannot know which message its turn answered; the server delivered it, and the
        // one in flight is it.
        ...(turnsTypedIntoPane(instance.harness) ? { inReplyToInFlight: true } : {}),
      },
      (record) => {
        if (record.inFlight === undefined) return { ...record };
        if (input.inReplyTo === undefined || input.inReplyTo === record.inFlight) {
          return {
            ...record,
            inFlight: undefined,
            inFlightWindow: undefined,
            log: [...record.log, { kind: "turn_settled", at: now() }],
          };
        }
        return {
          ...record,
          log: [
            ...record.log,
            {
              kind: "turn_settled",
              at: now(),
              note: `reply to message ${input.inReplyTo} does not settle the turn in flight (${record.inFlight})`,
            },
          ],
        };
      },
    ).pipe(Effect.mapError((error) => new BadRequestError({ message: error.message })));
    // A replayed relay changed nothing: it settled no turn, so it delivers nothing either.
    if (replayed) return message;
    yield* notify(change.id, id, { kind: "reply", id, message });
    yield* Effect.sync(() => announce("changes"));
    // A typed harness's settled turn is what lets its next message in.
    if (turnsTypedIntoPane(instance.harness)) yield* markSettled(change, id);
    yield* deliverTyped(change, id, { settled: true });
    return message;
  });

/** The latest subagent message: the current deliverable. With `turn`, the reply that answers that
 * inbound turn instead — null when it has not landed. A turn that names no inbound message is a
 * bad request, exactly as `await --turn` treats it; both are read-only. */
export const resultOfSubagent = (
  change: Change,
  id: string,
  turn?: number,
): Effect.Effect<SubagentMessage | null, NotFoundError | BadRequestError> =>
  Effect.gen(function* () {
    const record = yield* requireInstance(change, id);
    if (turn === undefined) {
      const reply = [...record.messages].reverse().find((message) => message.role === "subagent");
      return reply ?? null;
    }
    const known = record.messages.some((message) => message.role !== "subagent" && message.number === turn);
    if (!known) {
      return yield* new BadRequestError({ message: `subagent ${id} has no inbound message ${turn}` });
    }
    return replyForTurn(record.messages, turn, record.deliveredThrough ?? 0) ?? null;
  });

/** The extension's half: the next message to submit, an interrupted turn to leave alone, or
 * nothing yet. `after` is the last message number the caller already submitted; a live extension
 * that lost the response can be handed that message again, while a fresh extension (no `after`)
 * gets `interrupted` rather than a redelivery. */
export const nextForSubagent = (
  change: Change,
  id: string,
  after?: number,
): Effect.Effect<SubagentNextResponseDto, NotFoundError | BadRequestError> =>
  Effect.gen(function* () {
    yield* requireInstance(change, id);
    const deadline = Date.now() + longPollMs();
    for (;;) {
      // Subscribe before reading, and keep the subscription until the step settles: an event that
      // fires after the registration resolves the deferred; one that fired before is seen by the
      // claim below.
      const subscription = yield* subscribe(change.id, id);
      const step = yield* Effect.gen(function* () {
        const claimed = yield* claimInbound(changeDir(change), id, now(), after).pipe(
          Effect.mapError((error) => new BadRequestError({ message: error.message })),
        );
        if (claimed.status === "message") {
          return { done: true as const, result: { status: "message" as const, message: claimed.message } };
        }
        if (claimed.status === "interrupted") {
          return { done: true as const, result: { status: "interrupted" as const } };
        }
        const remaining = deadline - Date.now();
        if (remaining <= 0) return { done: true as const, result: { status: "none" as const } };
        const event = yield* subscription.await.pipe(Effect.timeoutOption(remaining));
        if (event._tag === "None") {
          return { done: true as const, result: { status: "none" as const } };
        }
        if (event.value.kind === "lost") {
          return { done: true as const, result: { status: "interrupted" as const } };
        }
        return { done: false as const };
      }).pipe(Effect.ensuring(subscription.close));
      if (step.done) return step.result;
      // inbound or reply: loop, claim, and either return the message or park again.
    }
  });

export type AwaitInput = {
  /** The subagents to await; empty means every subagent of the change. */
  readonly ids: readonly string[];
  /** `any` returns the first target that settles; `all` waits for every one of them. */
  readonly mode: "any" | "all";
  /** An explicit inbound turn to wait for instead of each target's latest. Only meaningful with a
   * single named target, and it may already have its reply while newer work runs. */
  readonly turn?: number;
};

/** How often a parked `await` re-checks state without an event: the reporter can flip
 * `@agent_status` to `waiting` with no message ever appended, and an idle read must not wait for
 * a wake that never comes. */
export const recheckMs = 2_000;

/** Block until a target can be processed — idle or waiting for input with nothing of the
 * orchestrator's still to deliver, or a reply already parked — with `lost`, `interrupted`, and
 * `timeout` at the horizon (the orchestrator's cue to check in on its subagents and await again).
 * Each target answers with its own outcome, carrying the turn it concerns and, when a reply
 * settles it, that reply's number. `any` answers for the first target that settles; `all` waits
 * for every target and orders the aggregate `lost` > `interrupted` > `ready`. With `input.turn`,
 * a single target waits for that turn's settlement instead of its latest. */
export const awaitReady = (
  change: Change,
  input: AwaitInput,
): Effect.Effect<SubagentAwaitResponseDto, NotFoundError | BadRequestError> =>
  Effect.gen(function* () {
    if (input.turn !== undefined && (!Number.isInteger(input.turn) || input.turn < 1)) {
      return yield* new BadRequestError({ message: "turn needs a positive message number" });
    }
    if (input.turn !== undefined && (input.ids.length !== 1 || input.mode === "all")) {
      return yield* new BadRequestError({ message: "turn awaits one named subagent" });
    }
    const records = yield* listInstances(changeDir(change));
    const targets = input.ids.length === 0 ? records.map((record) => record.id) : [...input.ids];
    for (const id of targets) {
      if (!records.some((record) => record.id === id)) return yield* notFound(id);
    }
    if (input.turn !== undefined) {
      // An explicit target must name an inbound turn that exists: waiting on a typo would park to
      // the horizon for nothing.
      const target = records.find((record) => record.id === targets[0]);
      const known = target?.messages.some(
        (message) => message.role !== "subagent" && message.number === input.turn,
      );
      if (known !== true) {
        return yield* new BadRequestError({
          message: `subagent ${targets[0]} has no inbound message ${input.turn}`,
        });
      }
    }
    if (targets.length === 0) return { status: "timeout", outcomes: [] };

    /** A timeout's answer: with the targets whose turn looks finished without a recorded reply,
     * read now, so the caller looks at their panes before it gives them up. */
    const timedOut = Effect.gen(function* () {
      const live = yield* liveBySubagent(change.id);
      const latest = yield* listInstances(changeDir(change));
      const overdue = targets.flatMap((id) => {
        const record = latest.find((one) => one.id === id);
        const late = record === undefined ? undefined : replyOverdueFor(record, live.get(id));
        // An await for one named turn speaks only of that turn.
        return late === undefined || (input.turn !== undefined && late.turn !== input.turn)
          ? []
          : [{ id, ...late }];
      });
      return {
        status: "timeout" as const,
        outcomes: [],
        ...(overdue.length === 0 ? {} : { overdue }),
      } satisfies SubagentAwaitResponseDto;
    });

    /** One subagent's own wait: settled by the read whenever it is ready, woken by the next
     * event, and re-checked on the tick for state the reporter changes without one. */
    const settleOne = (id: string): Effect.Effect<SubagentAwaitOutcomeDto> =>
      Effect.gen(function* () {
        for (;;) {
          // Subscribe before reading anything, and keep the subscription until the step settles:
          // an event that fires after the registration resolves the deferred; one that fired
          // before is seen by the read below (waiters.ts has the full argument).
          const subscription = yield* subscribe(change.id, id);
          const step = yield* Effect.gen(function* () {
            const live = yield* liveBySubagent(change.id);
            const entry = live.get(id);
            const record = yield* requireInstance(change, id).pipe(Effect.catch(() => Effect.succeed(null)));
            if (record === null) {
              return {
                done: true as const,
                result: {
                  id,
                  status: "lost" as const,
                  ...(input.turn === undefined ? {} : { turn: input.turn }),
                },
              };
            }
            const decision = awaitDecisionOf(record, viewInputOf(entry), input.turn);
            if (decision !== undefined) {
              return { done: true as const, result: { id, ...decision } };
            }
            // A lost window resolves the wait as itself (exit 5) — today's answer — while the
            // other events just wake a re-read of the state.
            const targetTurn = input.turn ?? latestInboundNumber(record.messages);
            const event = yield* subscription.await.pipe(Effect.timeoutOption(recheckMs));
            if (event._tag === "Some" && event.value.kind === "lost") {
              return {
                done: true as const,
                result: {
                  id,
                  status: "lost" as const,
                  ...(targetTurn > 0 ? { turn: targetTurn } : {}),
                },
              };
            }
            return { done: false as const };
          }).pipe(Effect.ensuring(subscription.close));
          if (step.done) return step.result;
        }
      });

    const waits = targets.map(settleOne);
    if (input.mode === "all") {
      // Every target must park concurrently and get the full horizon. Run them in sequence and a
      // slow first target would starve the rest: their reads happen only after it settles, so a
      // target that was already ready could still be timed out as if it never was.
      const settled = yield* Effect.all(waits, { concurrency: "unbounded" }).pipe(
        Effect.timeoutOption(longPollMs()),
      );
      if (settled._tag === "None") return yield* timedOut;
      const outcomes = settled.value;
      const status = outcomes.some((outcome) => outcome.status === "lost")
        ? ("lost" as const)
        : outcomes.some((outcome) => outcome.status === "interrupted")
          ? ("interrupted" as const)
          : ("ready" as const);
      return { status, outcomes };
    }
    const raced =
      waits.length > 1 ? Effect.raceAll(waits) : (waits[0] as Effect.Effect<SubagentAwaitOutcomeDto>);
    const result = yield* raced.pipe(Effect.timeoutOption(longPollMs()));
    if (result._tag === "None") return yield* timedOut;
    return { status: result.value.status, outcomes: [result.value] };
  });
