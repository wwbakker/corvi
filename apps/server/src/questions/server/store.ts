/** A change's questions on disk (`<change>/questions.json`): reading them, and applying one rule
 * of `../model.ts` at a time.
 *
 * Every write is a read-modify-write of one small file, serialized in this process by one lock,
 * so an agent asking while the user sends answers applies one after the other. The file is
 * written through a rename, so a reader never sees half of it. A change that never asked has no
 * file, which reads as no questions; a file that does not parse is a failure, never an empty
 * list a write would then replace. */
import { Effect, Schema, Semaphore } from "effect";

import { BadRequestError, InternalError, NotFoundError } from "@corvi/contracts/errors";
import type {
  ChangeQuestionsDto,
  InboxItemDto,
  QuestionAnswerInputDto,
  QuestionAskDto,
  QuestionDto,
  QuestionSessionDto,
} from "@corvi/contracts/questions";
import type { Change } from "@corvi/changes/record";

import { messageOf } from "../../capabilities/effect/support.ts";
import { readSidecar, writeSidecar } from "../../change/server/index.ts";
import { QuestionsFileSchema, type QuestionsFile } from "../file.ts";
import {
  answerQuestions,
  askQuestions,
  claimNotice,
  EMPTY_QUESTIONS,
  readInbox,
  unreadItems,
  withdrawQuestion,
  type QuestionsRefusal,
  type Ruled,
} from "../model.ts";
import { recordEvent } from "../../event-log/server/record.ts";

/** The name the questions file has in a change's directory. */
export const QUESTIONS_FILE = "questions.json";

/** One writer at a time, across every change: a write is one small file. */
const lock = Semaphore.makeUnsafe(1);

const now = (): string => new Date().toISOString();

const decodeFile = Schema.decodeUnknownOption(QuestionsFileSchema);

const unreadable = (change: Change, why: string): InternalError =>
  new InternalError({ message: `${change.id}: ${QUESTIONS_FILE} could not be read: ${why}` });

/** The change's questions file as it is now. */
export const readQuestionsFile = (change: Change): Effect.Effect<QuestionsFile, InternalError> =>
  Effect.flatMap(readSidecar(change.id, QUESTIONS_FILE), (text) => {
    if (text.trim() === "") return Effect.succeed(EMPTY_QUESTIONS);
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch (cause) {
      return Effect.fail(unreadable(change, messageOf(cause)));
    }
    const decoded = decodeFile(raw);
    return decoded._tag === "None"
      ? Effect.fail(unreadable(change, "it is not a questions file"))
      : Effect.succeed(decoded.value);
  });

const writeQuestionsFile = (change: Change, file: QuestionsFile): Effect.Effect<void, InternalError> =>
  writeSidecar(change.id, QUESTIONS_FILE, `${JSON.stringify(file, null, 2)}\n`, { atomic: true }).pipe(
    Effect.mapError(
      (failure) =>
        new InternalError({ message: `${change.id}: ${QUESTIONS_FILE} was not written: ${failure.message}` }),
    ),
  );

const refused = (refusal: QuestionsRefusal): BadRequestError | NotFoundError =>
  refusal.kind === "missing"
    ? new NotFoundError({ message: refusal.message })
    : new BadRequestError({ message: refusal.message });

export type QuestionsFailure = BadRequestError | NotFoundError | InternalError;

/** Read, apply one rule, write: the whole of it under the lock. */
const update = <A>(
  change: Change,
  rule: (file: QuestionsFile) => Ruled<A>,
): Effect.Effect<{ readonly file: QuestionsFile } & A, QuestionsFailure> =>
  lock.withPermits(1)(
    Effect.gen(function* () {
      const before = yield* readQuestionsFile(change);
      const applied = rule(before);
      if (!applied.ok) return yield* refused(applied.refusal);
      // A rule that changed nothing answers the file it was given: nothing to write.
      if (applied.file !== before) yield* writeQuestionsFile(change, applied.file);
      return applied;
    }),
  );

export const viewOf = (file: QuestionsFile): ChangeQuestionsDto => ({
  questions: file.questions,
  unread: unreadItems(file).length,
});

/** The change's questions, and how many answers its agent has not read. */
export const questionsOf = (change: Change): Effect.Effect<ChangeQuestionsDto, InternalError> =>
  Effect.map(readQuestionsFile(change), viewOf);

const counted = (count: number, noun: string): string => `${count} ${noun}${count === 1 ? "" : "s"}`;

export const ask = (
  change: Change,
  asks: readonly QuestionAskDto[],
  session: QuestionSessionDto | undefined,
): Effect.Effect<readonly QuestionDto[], QuestionsFailure> =>
  Effect.map(
    update(change, (file) =>
      askQuestions(file, asks, { ...(session === undefined ? {} : { session }), at: now() }),
    ),
    (applied) => {
      recordEvent({
        kind: "question.asked",
        change: change.id,
        title: counted(applied.asked.length, "question") + " asked",
        detail: applied.asked.map((one) => one.header).join(", "),
      });
      return applied.asked;
    },
  );

/** The user's answers, together. Answers how the questions stand, and whether any answer is
 * something to tell the agent. */
export const answer = (
  change: Change,
  answers: readonly QuestionAnswerInputDto[],
): Effect.Effect<{ readonly view: ChangeQuestionsDto; readonly changed: boolean }, QuestionsFailure> =>
  Effect.map(
    update(change, (file) => answerQuestions(file, answers, now())),
    (applied) => {
      const changed = applied.changed.length;
      if (changed > 0)
        recordEvent({
          kind: "question.answered",
          change: change.id,
          title: counted(changed, "question") + " answered",
        });
      return { view: viewOf(applied.file), changed: changed > 0 };
    },
  );

export const withdraw = (change: Change, id: number): Effect.Effect<QuestionDto, QuestionsFailure> =>
  Effect.map(
    update(change, (file) => withdrawQuestion(file, id, now())),
    (applied) => applied.question,
  );

/** The unread inbox items, marked read by this call. */
export const readUnread = (change: Change): Effect.Effect<readonly InboxItemDto[], QuestionsFailure> =>
  Effect.map(
    update(change, (file) => ({ ok: true, ...readInbox(file, now()) })),
    (applied) => applied.items,
  );

/** Claim the unread items one asker was not told about yet, marking them told: how many there
 * are to tell it about. Under the lock, so two pushes never both tell, and none tells of an item
 * the agent read meanwhile. */
export const claimUnnotified = (
  change: Change,
  session: QuestionSessionDto,
): Effect.Effect<number, QuestionsFailure> =>
  Effect.map(
    update(change, (file) => ({ ok: true, ...claimNotice(file, session, now()) })),
    (applied) => applied.items.length,
  );
