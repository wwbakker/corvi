/**
 * Turn delivery for a change's subagents: sending a message as a turn, recording what a turn answered, and the long-poll waits for a result or for the subagent to be ready.
 */
import { Effect } from "effect";

import {
  awaitDecisionOf,
  latestInboundNumber,
  replyForTurn,
  viewOf,
  type SubagentMessage,
  type SubagentWithMessages,
} from "@corvi/agents/instance";
import { turnsTypedIntoPane } from "../../harnesses/server/implementation.ts";
import { appendMessageAndPatch, claimInbound, listInstances } from "@corvi/agents/node";
import {
  SUBAGENT_LONG_POLL_SECONDS,
  type SubagentAwaitOutcomeDto,
  type SubagentAwaitStatusDto,
  type SubagentNextResponseDto,
  type SubagentAwaitResponseDto,
  type SubagentSentDto,
} from "@corvi/contracts/subagents";
import { BadRequestError, NotFoundError } from "@corvi/contracts/errors";
import { announce } from "../../capabilities/bus.ts";
import { changeDir } from "../../change/server/index.ts";
import type { Change } from "@corvi/changes/record";
import type { GlobalExtensionName } from "@corvi/agents/node";
import { claimIsStale, deliverTyped, markSettled } from "./typed.ts";
import { endedBySubagent, seenWindows, SubagentPresence, type Ended, type SeenWindow } from "./presence.ts";
import { notify, subscribe } from "./waiters.ts";
import { asOnHome } from "../../workers/server/homes.ts";
import {
  now,
  viewInputOf,
  paneStatusOf,
  notFound,
  replyOverdueFor,
  currentExtensionProblems,
  reopenDetached,
  requireInstance,
  type Reopened,
  type SubagentLauncher,
} from "./instances.ts";
import { recordEvent } from "../../event-log/server/record.ts";
import { placesInQueue } from "../../pools/server/admit.ts";
import { workspaceOf } from "../../workspace/server/index.ts";

/** The longest an `await`/`next` parks before answering "nothing yet": the caller re-issues.
 * `SUBAGENT_LONG_POLL_SECONDS` keeps it under the client's own wait for a response.
 * `CORVI_SUBAGENT_POLL_MS`, read per call, shortens it for a test. */
const longPollMs = (): number =>
  Number(process.env.CORVI_SUBAGENT_POLL_MS) || SUBAGENT_LONG_POLL_SECONDS * 1000;

/** Append an inbound message and wake `next`. An open `inFlight` — an interrupted turn — is set
 * aside first, with a `continued` entry, so the new message is what the extension receives; this
 * is what the one-click Continue sends. A subagent whose window is gone (a reboot, a host restart)
 * is reopened to deliver it (`reopenDetached`); a reopen that fails leaves the message stored and
 * the send answered, and `await` then answers lost. With `queue`, a window whose pool is full is waited
 * for, and the answer says where. */
export const sendToSubagent = (
  change: Change,
  id: string,
  text: string,
  from: "orchestrator" | "user",
  key?: string,
  launcher?: SubagentLauncher,
  queue = false,
): Effect.Effect<SubagentSentDto, NotFoundError | BadRequestError, SubagentPresence> =>
  Effect.gen(function* () {
    const presence = yield* SubagentPresence;
    const instance = yield* requireInstance(change, id);
    const typed = turnsTypedIntoPane(instance.harness);
    // A typed harness's (claude's, agy's) new message waits for the turn in flight to settle, so
    // that turn is still the one its next reply answers — unless its window is gone, when nothing
    // will ever settle it and the new message takes its place, as for any harness. Gone means seen
    // gone: a host that cannot be read says nothing, and leaves the claim alone — and then opens
    // nothing either, since a window opened over a claim kept would start on nothing.
    const seen = typed
      ? yield* presence.live(change.id).pipe(
          Effect.map((live) => ({ read: true, stale: claimIsStale(instance, live.get(id)) })),
          Effect.orElseSucceed(() => ({ read: false, stale: false })),
        )
      : { read: true, stale: true };
    const stale = seen.stale;
    const { message, replayed } = yield* appendMessageAndPatch(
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
    // A retried send changed nothing: it wakes, opens and delivers nothing either.
    if (replayed) return message;
    const reopened: Reopened = !seen.read
      ? "nothing"
      : yield* reopenDetached(change, id, launcher, queue).pipe(
          Effect.catch((failure) =>
            Effect.as(
              Effect.sync(() =>
                console.error(
                  `subagent ${id}: reopening to deliver message ${message.number} failed: ${failure.message}`,
                ),
              ),
              "nothing" as const,
            ),
          ),
        );
    // Woken only now, so an await parked on a detached subagent reads the reopened window rather
    // than the gap before it.
    yield* notify(change.id, id, { kind: "inbound", id, message });
    yield* Effect.sync(() => announce("changes"));
    // A reopened typed harness starts on the message (`launchPrompt`); any other window is told.
    if (reopened === "nothing") yield* deliverTyped(change, id);
    return typeof reopened === "string" ? message : { ...message, queued: reopened.queued };
  });

/** A settled subagent turn, relayed by the harness extension. Appends the reply — with `inReplyTo`
 * naming the inbound message it answers, when the relay echoed one — and wakes `await` and the UI.
 * It clears `inFlight` only when the reply settles the claimed turn (an unattributed old relay, or
 * a matching `inReplyTo`); a reply for a superseded delivered turn leaves the newer claim alone, so
 * a late turn-1 answer cannot make turn 2 look settled. A turn that `failed` is settled the same way,
 * and its reply says why there is no answer. */
export const recordTurn = (
  change: Change,
  id: string,
  input: {
    readonly text: string;
    readonly key?: string;
    readonly pane?: string;
    readonly inReplyTo?: number;
    readonly failed?: string;
  },
): Effect.Effect<SubagentMessage, NotFoundError | BadRequestError, SubagentPresence> =>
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
        ...(input.failed === undefined ? {} : { failed: input.failed }),
      },
      (record, message) => {
        if (record.inFlight === undefined) return { ...record };
        if (input.inReplyTo === undefined || input.inReplyTo === record.inFlight) {
          return {
            ...record,
            inFlight: undefined,
            inFlightWindow: undefined,
            log: [
              ...record.log,
              {
                kind: "turn_settled",
                at: now(),
                ...(message.failed === undefined ? {} : { note: `failed: ${message.failed}` }),
              },
            ],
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
    recordEvent({
      kind: "subagent.replied",
      change: change.id,
      title: message.failed === undefined ? `Subagent ${id} replied` : `Subagent ${id} failed`,
      ...(message.failed === undefined ? {} : { detail: message.failed }),
    });
    yield* Effect.sync(() => announce("changes"));
    // A typed harness's settled turn is what lets its next message in.
    if (turnsTypedIntoPane(instance.harness)) yield* markSettled(change, id);
    yield* deliverTyped(change, id, { settled: true });
    return message;
  });

/** The refusal of a turn number that names no inbound message, with the numbers that do: a turn
 * is the message number create or send printed, not a count of turns. */
const noInboundMessage = (
  id: string,
  messages: readonly { readonly number: number; readonly role: string }[],
  turn: number,
): string => {
  const inbound = messages.filter((message) => message.role !== "subagent").map((message) => message.number);
  const listed =
    inbound.length <= 1 ? inbound.join("") : `${inbound.slice(0, -1).join(", ")} and ${inbound.at(-1)}`;
  return inbound.length === 0
    ? `subagent ${id} has no inbound message ${turn}: none was sent to it yet`
    : `subagent ${id} has no inbound message ${turn} — a turn is the message number create or send printed: ${listed}`;
};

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
    if (!known) return yield* new BadRequestError({ message: noInboundMessage(id, record.messages, turn) });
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
      // Acquired and released as one: an interruption (a client that hangs up) can never land
      // between the registration and the finalizer that removes it.
      const step = yield* Effect.acquireUseRelease(
        subscribe(change.id, id),
        (subscription) =>
          Effect.gen(function* () {
            // Uninterruptible: a client that hangs up lands at the park below, never inside this
            // locked read-modify-write (an interrupted fiber gives the lock back while its write
            // still runs, and the next writer would race it).
            const claimed = yield* claimInbound(changeDir(change), id, now(), after).pipe(
              Effect.mapError((error) => new BadRequestError({ message: error.message })),
              Effect.uninterruptible,
            );
            if (claimed.status === "message") {
              return {
                done: true as const,
                result: {
                  status: "message" as const,
                  message: { ...claimed.message, body: asOnHome(change.id, claimed.message.body) },
                },
              };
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
          }),
        (subscription) => subscription.close,
      );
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
  /** How long to park, in milliseconds: 0 answers at once. Cut to the long poll's own limit;
   * absent, that limit. */
  readonly waitMs?: number;
};

/** One target as it stands, for every await's answer: what the orchestrator checks in on. */
const statusOf = (
  record: SubagentWithMessages,
  window: SeenWindow,
  ended: Ended | undefined,
): SubagentAwaitStatusDto => {
  const view = viewOf(record, viewInputOf(window), record.messages);
  const turn = latestInboundNumber(record.messages);
  const turnAt = record.messages.find((message) => message.number === turn)?.at;
  const pane = paneStatusOf(window.live);
  return {
    id: record.id,
    presence: view.presence,
    activity: view.activity,
    interrupted: view.interrupted,
    awaitingReply: view.awaitingReply,
    ...(view.failed === undefined ? {} : { failed: view.failed }),
    ...(turn > 0 ? { turn } : {}),
    ...(turnAt === undefined ? {} : { turnAt }),
    ...(pane === undefined ? {} : { pane }),
    ...(view.interrupted && ended !== undefined ? { windowEnded: ended } : {}),
    ...(record.queuedAt === undefined || window.live !== undefined ? {} : { queuedAt: record.queuedAt }),
  };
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
 * for every target and orders the aggregate `lost` > `interrupted` > `failed` > `ready`. With `input.turn`,
 * a single target waits for that turn's settlement instead of its latest. */
export const awaitReady = (
  change: Change,
  input: AwaitInput,
): Effect.Effect<SubagentAwaitResponseDto, NotFoundError | BadRequestError, SubagentPresence> =>
  Effect.gen(function* () {
    if (input.turn !== undefined && (!Number.isInteger(input.turn) || input.turn < 1)) {
      return yield* new BadRequestError({ message: "turn needs a positive message number" });
    }
    if (input.turn !== undefined && (input.ids.length !== 1 || input.mode === "all")) {
      return yield* new BadRequestError({ message: "turn awaits one named subagent" });
    }
    if (input.waitMs !== undefined && (!Number.isInteger(input.waitMs) || input.waitMs < 0)) {
      return yield* new BadRequestError({ message: "wait needs a whole, non-negative number" });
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
          message: noInboundMessage(targets[0] ?? "", target?.messages ?? [], input.turn),
        });
      }
    }
    const horizonMs = Math.min(input.waitMs ?? longPollMs(), longPollMs());

    /** The live windows and the records, read once: everything one answer says comes from one
     * snapshot, so its outcomes, `overdue` and `subagents` cannot contradict each other. */
    type Snapshot = {
      readonly seen: (id: string) => SeenWindow;
      /** How each subagent's last window ended, as the host still knows it. */
      readonly ended: ReadonlyMap<string, Ended>;
      readonly latest: readonly SubagentWithMessages[];
      readonly problems: ReadonlyMap<GlobalExtensionName, string>;
    };
    const snapshot: Effect.Effect<Snapshot, never, SubagentPresence> = Effect.gen(function* () {
      const seen = yield* seenWindows(change.id);
      const ended = yield* endedBySubagent(change.id);
      const latest = yield* listInstances(changeDir(change));
      const problems = yield* currentExtensionProblems();
      return { seen, ended, latest, problems };
    });
    /** Every target as it stands in the snapshot, in the order awaited: part of every answer. */
    const statusesIn = (snap: Snapshot): SubagentAwaitStatusDto[] =>
      targets.flatMap((id) => {
        const record = snap.latest.find((one) => one.id === id);
        return record === undefined ? [] : [statusOf(record, snap.seen(id), snap.ended.get(id))];
      });

    if (targets.length === 0) return { status: "timeout", outcomes: [], subagents: [] };

    /** A timeout's answer: how each target stands, and those whose turn looks finished without a
     * recorded reply, so the caller looks at their panes before it gives them up. */
    const timedOutIn = (snap: Snapshot): SubagentAwaitResponseDto => {
      const overdue = targets.flatMap((id) => {
        const record = snap.latest.find((one) => one.id === id);
        const late = record === undefined ? undefined : replyOverdueFor(record, snap.seen(id), snap.problems);
        // An await for one named turn speaks only of that turn.
        return late === undefined || (input.turn !== undefined && late.turn !== input.turn)
          ? []
          : [{ id, ...late }];
      });
      return {
        status: "timeout",
        outcomes: [],
        ...(overdue.length === 0 ? {} : { overdue }),
        subagents: statusesIn(snap),
      };
    };
    /** A timeout's answer with where each one that waits for a slot stands. Asked only then: it reads
     * the workspace's sessions, and an agent that hears its pool cannot move need not wait again. */
    const withPlaces = (answer: SubagentAwaitResponseDto): Effect.Effect<SubagentAwaitResponseDto> =>
      answer.status !== "timeout" || answer.subagents?.some((one) => one.queuedAt !== undefined) !== true
        ? Effect.succeed(answer)
        : Effect.map(placesInQueue(workspaceOf(change)), (placeOf) => ({
            ...answer,
            subagents: answer.subagents?.map((status) => {
              const queued = placeOf({ kind: "subagent", change: change.id, id: status.id });
              return queued === undefined ? status : { ...status, queued };
            }),
          }));
    /** A settled answer, with how every target stands once it settled. */
    const withStatus = (
      response: SubagentAwaitResponseDto,
    ): Effect.Effect<SubagentAwaitResponseDto, never, SubagentPresence> =>
      Effect.map(snapshot, (snap) => ({ ...response, subagents: statusesIn(snap) }));

    type Decision = { readonly outcome?: SubagentAwaitOutcomeDto; readonly targetTurn: number };
    /** One target's decision from its record (null: it is gone) and its window: its outcome when it
     * is settled, and the turn it is on. */
    const decideIn = (id: string, record: SubagentWithMessages | null, window: SeenWindow): Decision => {
      if (record === null) {
        const outcome = {
          id,
          status: "lost" as const,
          ...(input.turn === undefined ? {} : { turn: input.turn }),
        };
        return { outcome, targetTurn: input.turn ?? 0 };
      }
      const decision = awaitDecisionOf(record, viewInputOf(window), input.turn);
      const targetTurn = input.turn ?? latestInboundNumber(record.messages);
      return decision === undefined ? { targetTurn } : { outcome: { id, ...decision }, targetTurn };
    };
    /** One target as it is now, read on its own: the park re-reads only its own record. */
    const decideNow = (id: string): Effect.Effect<Decision, never, SubagentPresence> =>
      Effect.gen(function* () {
        const seen = yield* seenWindows(change.id);
        const record = yield* requireInstance(change, id).pipe(Effect.catch(() => Effect.succeed(null)));
        return decideIn(id, record, seen(id));
      });

    /** One subagent's own wait: settled by the read whenever it is ready, woken by the next
     * event, and re-checked on the tick for state the reporter changes without one. */
    const settleOne = (id: string): Effect.Effect<SubagentAwaitOutcomeDto, never, SubagentPresence> =>
      Effect.gen(function* () {
        for (;;) {
          // Subscribe before reading anything, and keep the subscription until the step settles:
          // an event that fires after the registration resolves the deferred; one that fired
          // before is seen by the read below (waiters.ts has the full argument).
          // Acquired and released as one, so an interruption never strands the registration.
          const step = yield* Effect.acquireUseRelease(
            subscribe(change.id, id),
            (subscription) =>
              Effect.gen(function* () {
                const { outcome, targetTurn } = yield* decideNow(id);
                if (outcome !== undefined) return { done: true as const, result: outcome };
                // A lost window resolves the wait as itself (exit 5) — today's answer — while the
                // other events just wake a re-read of the state.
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
              }),
            (subscription) => subscription.close,
          );
          if (step.done) return step.result;
        }
      });

    /** The answer once outcomes are in: `all` orders the aggregate, `any` carries its one. */
    const settledAs = (outcomes: readonly SubagentAwaitOutcomeDto[]): SubagentAwaitResponseDto => ({
      status: outcomes.some((outcome) => outcome.status === "lost")
        ? "lost"
        : outcomes.some((outcome) => outcome.status === "interrupted")
          ? "interrupted"
          : outcomes.some((outcome) => outcome.status === "failed")
            ? "failed"
            : "ready",
      outcomes,
    });

    /** The state as it is, from one snapshot, with no park: a check-in's answer, and the one of a
     * wait whose time ran out. A reply can be there without the wait having read it. */
    const asItStands = Effect.map(snapshot, (snap): SubagentAwaitResponseDto => {
      const settled = targets.flatMap((id) => {
        const { outcome } = decideIn(id, snap.latest.find((one) => one.id === id) ?? null, snap.seen(id));
        return outcome === undefined ? [] : [outcome];
      });
      if (input.mode === "all" ? settled.length === targets.length : settled.length > 0) {
        return {
          ...settledAs(input.mode === "all" ? settled : settled.slice(0, 1)),
          subagents: statusesIn(snap),
        };
      }
      return timedOutIn(snap);
    }).pipe(Effect.flatMap(withPlaces));
    if (horizonMs === 0) return yield* asItStands;

    const waits = targets.map(settleOne);
    if (input.mode === "all") {
      // Every target must park concurrently and get the full horizon. Run them in sequence and a
      // slow first target would starve the rest: their reads happen only after it settles, so a
      // target that was already ready could still be timed out as if it never was.
      const settled = yield* Effect.all(waits, { concurrency: "unbounded" }).pipe(
        Effect.timeoutOption(horizonMs),
      );
      if (settled._tag === "None") return yield* asItStands;
      return yield* withStatus(settledAs(settled.value));
    }
    const raced =
      waits.length > 1
        ? Effect.raceAll(waits)
        : (waits[0] as Effect.Effect<SubagentAwaitOutcomeDto, never, SubagentPresence>);
    const result = yield* raced.pipe(Effect.timeoutOption(horizonMs));
    if (result._tag === "None") return yield* asItStands;
    return yield* withStatus({ status: result.value.status, outcomes: [result.value] });
  });
