/** A change's questions and its agent's inbox as one value, and the rules that change it.
 *
 * Pure: every rule takes the file as it is and answers the file as it becomes, or why not. The
 * store (`./server/store.ts`) reads, applies one rule and writes, under its lock.
 *
 * The one rule worth stating: an inbox item is made only when an answer changes what the agent is
 * working on. The agent works on a question's recommended option until the user answers, so
 * confirming that option tells it nothing; any other answer does, and so does a later answer that
 * differs from the one before it. A question asked to wait for is the exception: the agent stopped
 * for it, so its first answer is an item even when it confirms the recommendation. */
import {
  effectiveAnswer,
  OPTIONS_PER_QUESTION,
  QUESTION_HEADER_LENGTH,
  QUESTIONS_PER_ASK,
  type InboxItemDto,
  type QuestionAnswerInputDto,
  type QuestionAskDto,
  type QuestionDto,
  type QuestionSessionDto,
  type QuestionsMode,
} from "@corvi/contracts/questions";

import type { QuestionsFile, StoredInboxItem } from "./file.ts";

export const EMPTY_QUESTIONS: QuestionsFile = { questions: [], inbox: [] };

/** Why a rule refused: the caller's mistake, or a question that is not there. */
export type QuestionsRefusal =
  | { readonly kind: "invalid"; readonly message: string }
  | { readonly kind: "missing"; readonly message: string };

/** What a rule answers: the file as it becomes with what the rule made, or why it refused. */
export type Ruled<A> =
  | ({ readonly ok: true; readonly file: QuestionsFile } & A)
  | { readonly ok: false; readonly refusal: QuestionsRefusal };

type Refused = { readonly ok: false; readonly refusal: QuestionsRefusal };

const invalid = (message: string): Refused => ({ ok: false, refusal: { kind: "invalid", message } });
const missing = (id: number): Refused => ({
  ok: false,
  refusal: { kind: "missing", message: `no question ${id}` },
});

/** What is wrong with one asked question, as a sentence; undefined when nothing is. */
const askProblem = (ask: QuestionAskDto, where: string): string | undefined => {
  if (ask.question.trim() === "") return `${where}: question is empty`;
  const header = ask.header.trim();
  if (header === "") return `${where}: header is empty`;
  if (header.length > QUESTION_HEADER_LENGTH)
    return `${where}: header "${header}" is longer than ${QUESTION_HEADER_LENGTH} characters`;
  const { min, max } = OPTIONS_PER_QUESTION;
  if (ask.options.length < min || ask.options.length > max)
    return `${where}: ${ask.options.length} options (a question takes ${min} to ${max}; the user can always answer in their own words)`;
  const labels = ask.options.map((option) => option.label.trim());
  if (labels.some((label) => label === "")) return `${where}: an option has no label`;
  if (new Set(labels).size !== labels.length) return `${where}: two options share a label`;
  const recommended = ask.options.filter((option) => option.recommended === true).length;
  if (recommended !== 1)
    return `${where}: ${recommended} options are recommended (exactly one must be: the one you continue with)`;
  return undefined;
};

/** Add the asked questions, numbered on from the last one. All of them, or none. */
export const askQuestions = (
  file: QuestionsFile,
  asks: readonly QuestionAskDto[],
  context: { readonly session?: QuestionSessionDto; readonly at: string },
): Ruled<{ readonly asked: readonly QuestionDto[] }> => {
  if (asks.length < 1 || asks.length > QUESTIONS_PER_ASK)
    return invalid(`${asks.length} questions (one call takes 1 to ${QUESTIONS_PER_ASK})`);
  for (const [index, ask] of asks.entries()) {
    const problem = askProblem(ask, `questions[${index}]`);
    if (problem !== undefined) return invalid(problem);
  }
  const first = file.questions.reduce((highest, question) => Math.max(highest, question.id), 0) + 1;
  const asked = asks.map((ask, index): QuestionDto => ({
    id: first + index,
    question: ask.question.trim(),
    header: ask.header.trim(),
    options: ask.options.map((option) => ({
      label: option.label.trim(),
      description: option.description.trim(),
      ...(option.recommended === true ? { recommended: true } : {}),
    })),
    ...(ask.wait === true ? { wait: true } : {}),
    state: "open",
    ...(context.session === undefined ? {} : { asker: context.session }),
    createdAt: context.at,
    updatedAt: context.at,
  }));
  return { ok: true, file: { ...file, questions: [...file.questions, ...asked] }, asked };
};

const sameAnswer = (
  one: ReturnType<typeof effectiveAnswer>,
  other: ReturnType<typeof effectiveAnswer>,
): boolean =>
  one.kind === "option"
    ? other.kind === "option" && other.label === one.label
    : other.kind === "text" && other.text === one.text;

/** Apply the user's answers for a change, together. Each answered question is `answered`; the
 * ones whose answer differs from what the agent was working on each get an inbox item, and so does
 * the first answer to one the agent waits for. All of them, or none. */
export const answerQuestions = (
  file: QuestionsFile,
  answers: readonly QuestionAnswerInputDto[],
  at: string,
): Ruled<{ readonly changed: readonly number[] }> => {
  if (answers.length === 0) return invalid("no answers given");
  if (new Set(answers.map((answer) => answer.id)).size !== answers.length)
    return invalid("a question is answered twice");
  const byId = new Map(file.questions.map((question) => [question.id, question]));
  const changed: number[] = [];
  for (const input of answers) {
    const question = byId.get(input.id);
    if (question === undefined) return missing(input.id);
    if (question.state === "withdrawn") return invalid(`question ${input.id} was withdrawn by the agent`);
    if (input.kind === "option" && !question.options.some((option) => option.label === input.label))
      return invalid(`question ${input.id} has no option "${input.label}"`);
    if (input.kind === "text" && input.text.trim() === "")
      return invalid(`question ${input.id}: the answer is empty`);
    const answer =
      input.kind === "option"
        ? ({ kind: "option", label: input.label, at } as const)
        : ({ kind: "text", text: input.text.trim(), at } as const);
    const awaited = question.wait === true && question.state === "open";
    if (awaited || !sameAnswer(effectiveAnswer(question), effectiveAnswer({ ...question, answer })))
      changed.push(question.id);
    byId.set(question.id, { ...question, state: "answered", answer, updatedAt: at });
  }
  const nextItem = file.inbox.reduce((highest, item) => Math.max(highest, item.id), 0) + 1;
  // An item the agent has not read yet is replaced by the newer answer to its question: read
  // items show the question as it stands, so two would say the same thing twice.
  const kept = file.inbox.filter((item) => item.readAt !== undefined || !changed.includes(item.questionId));
  return {
    ok: true,
    file: {
      questions: file.questions.map((question) => byId.get(question.id) ?? question),
      inbox: [
        ...kept,
        ...changed.map((questionId, index): StoredInboxItem => ({
          id: nextItem + index,
          kind: "answer",
          questionId,
          createdAt: at,
        })),
      ],
    },
    changed,
  };
};

/** Mark a question as no longer mattering. One the user already answered stays answered: the
 * answer is the record of what they decided. */
export const withdrawQuestion = (
  file: QuestionsFile,
  id: number,
  at: string,
): Ruled<{ readonly question: QuestionDto }> => {
  const question = file.questions.find((one) => one.id === id);
  if (question === undefined) return missing(id);
  if (question.state === "answered") return invalid(`question ${id} is already answered by the user`);
  const withdrawn: QuestionDto = { ...question, state: "withdrawn", updatedAt: at };
  return {
    ok: true,
    file: { ...file, questions: file.questions.map((one) => (one.id === id ? withdrawn : one)) },
    question: withdrawn,
  };
};

export const unreadItems = (file: QuestionsFile): readonly StoredInboxItem[] =>
  file.inbox.filter((item) => item.readAt === undefined);

/** The unread items as the agent reads them, and the file with them read. */
export const readInbox = (
  file: QuestionsFile,
  at: string,
): { readonly file: QuestionsFile; readonly items: readonly InboxItemDto[] } => {
  const byId = new Map(file.questions.map((question) => [question.id, question]));
  const items = unreadItems(file).flatMap((item): InboxItemDto[] => {
    const question = byId.get(item.questionId);
    return question === undefined
      ? []
      : [{ id: item.id, kind: item.kind, question, createdAt: item.createdAt }];
  });
  // Nothing unread: the same file, which the store then does not write.
  if (unreadItems(file).length === 0) return { file, items };
  return {
    file: {
      ...file,
      inbox: file.inbox.map((item) => (item.readAt === undefined ? { ...item, readAt: at } : item)),
    },
    items,
  };
};

/** The panes to tell there is something to read: each asker with an unread item nobody was told
 * about yet, with how many. An item whose question names no asker has no pane to tell. */
export const askersToNotify = (
  file: QuestionsFile,
): readonly { readonly session: QuestionSessionDto; readonly items: readonly number[] }[] => {
  const askers = new Map(file.questions.map((question) => [question.id, question.asker]));
  const bySession = new Map<string, { session: QuestionSessionDto; items: number[] }>();
  for (const item of unreadItems(file)) {
    if (item.notifiedAt !== undefined) continue;
    const session = askers.get(item.questionId);
    if (session === undefined) continue;
    const key = `${session.sessionId}#${session.incarnation}`;
    const entry = bySession.get(key) ?? { session, items: [] };
    entry.items.push(item.id);
    bySession.set(key, entry);
  }
  return [...bySession.values()];
};

/** Claim what one asker is to be told about: its unread items nobody was told about yet, marked
 * as told. Decided on the file as it is at that moment, so two claims never both get an item and
 * an item read in between is not claimed. Nothing to claim answers the same file. */
export const claimNotice = (
  file: QuestionsFile,
  session: QuestionSessionDto,
  at: string,
): { readonly file: QuestionsFile; readonly items: readonly number[] } => {
  const items =
    askersToNotify(file).find(
      (asker) =>
        asker.session.sessionId === session.sessionId && asker.session.incarnation === session.incarnation,
    )?.items ?? [];
  if (items.length === 0) return { file, items };
  return {
    file: {
      ...file,
      inbox: file.inbox.map((item) => (items.includes(item.id) ? { ...item, notifiedAt: at } : item)),
    },
    items,
  };
};

/** A live pane as the stale-window rule needs it: its window, whether it is a subagent's, and the
 * setting it recorded when it opened (absent for a pane opened before panes recorded one). */
export type PaneQuestions = {
  readonly window: string;
  readonly subagent: boolean;
  readonly questions: string | undefined;
};

/** The windows whose questions go elsewhere than the change's setting now says: one of their
 * panes opened under the other setting. A pane that recorded none opened before panes recorded
 * one: what it was opened with is not known, so it is never named. A subagent's pane has no
 * setting of its own to be stale. */
export const staleWindowIds = (mode: QuestionsMode, panes: readonly PaneQuestions[]): ReadonlySet<string> => {
  const now = mode === "corvi" ? "corvi" : "harness";
  return new Set(
    panes
      .filter((pane) => !pane.subagent && pane.questions !== undefined && pane.questions !== now)
      .map((pane) => pane.window),
  );
};
