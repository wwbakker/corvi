/** A change's questions for its user, and the answers that come back.
 *
 * `ask` posts questions and returns at once: the agent goes on working on its recommendations,
 * and the user answers on Corvi's Questions page when they get to it. An answer that differs
 * from the recommendation arrives as an unread inbox item, which `read` returns and marks read.
 * A question asked with `wait` is one the agent stops at instead: its first answer is an item.
 * Every other operation's output ends with a notice while there are unread items
 * (`inboxNoticeFor`), which is how an agent that is working hears of them. */
import { Schema } from "effect";

import { ChangeId } from "@corvi/contracts/changes";
import { paneRoleOf } from "@corvi/contracts/pane-role";
import {
  effectiveAnswer,
  QUESTION_HEADER_LENGTH,
  QuestionAskSchema,
  questionsThroughCorvi,
  recommendedOption,
  unreadNotice,
  type InboxItemDto,
  type QuestionAskDto,
  type QuestionDto,
  type QuestionSessionDto,
} from "@corvi/contracts/questions";

import { CliFailure, EXIT } from "../errors.ts";
import { done, inChange } from "./shared.ts";
import { operation, type AnyOperation, type OperationContext } from "./types.ts";

const sessionFrom = (env: Readonly<Record<string, string | undefined>>): QuestionSessionDto | undefined => {
  const sessionId = env.CORVI_SESSION_ID;
  const raw = env.CORVI_SESSION_INCARNATION;
  const incarnation = raw === undefined ? NaN : Number(raw);
  if (!sessionId || !Number.isInteger(incarnation) || incarnation < 0) return undefined;
  return { sessionId, incarnation };
};

const decodeAsks = Schema.decodeUnknownSync(Schema.Array(QuestionAskSchema));

/** The questions as given: a list from a tool call, or JSON text from `--from` or stdin. A
 * problem is the text that says what is wrong with them. */
const parsedAsks = (
  given: readonly QuestionAskDto[] | string,
): { readonly asks: readonly QuestionAskDto[] } | { readonly problem: string } => {
  if (typeof given !== "string") return { asks: given };
  try {
    return { asks: decodeAsks(JSON.parse(given)) };
  } catch (error) {
    return {
      problem: `the questions are not a JSON list of { question, header, options: [{ label, description, recommended }] }: ${error instanceof Error ? error.message.split("\n")[0] : String(error)}`,
    };
  }
};

const asksOf = (given: readonly QuestionAskDto[] | string): readonly QuestionAskDto[] => {
  const parsed = parsedAsks(given);
  if ("problem" in parsed) throw new CliFailure(parsed.problem, EXIT.usage);
  return parsed.asks;
};

const answerText = (question: QuestionDto): string => {
  const answer = effectiveAnswer(question);
  return answer.kind === "option" ? answer.label : `"${answer.text}" (the user's own words)`;
};

/** Whether the user's answer is the option the agent recommended: nothing for it to redo. */
const confirmsRecommendation = (question: QuestionDto): boolean =>
  question.answer?.kind === "option" && question.answer.label === recommendedOption(question)?.label;

/** How the change's questions stand, in one line: a confirmed recommendation is never an unread
 * item, so without this "nothing unread" reads the same whether nobody answered or the user
 * agreed. Undefined when no question is open or answered. `list` is how the surface spells the
 * call that lists each one. */
const standingLine = (questions: readonly QuestionDto[], list: string): string | undefined => {
  const unanswered = questions.filter((one) => one.state === "open");
  const waiting = unanswered.filter((one) => one.wait === true).length;
  const open = unanswered.length - waiting;
  const answered = questions.filter((one) => one.state === "answered");
  const confirmed = answered.filter(confirmsRecommendation).length;
  const differing = answered.length - confirmed;
  const parts = [
    ...(open === 0 ? [] : [`${open} open (not answered yet: keep to your recommendation)`]),
    ...(waiting === 0 ? [] : [`${waiting} you wait for (not answered yet: stay stopped)`]),
    ...(confirmed === 0 ? [] : [`${confirmed} answered as you recommended`]),
    ...(differing === 0 ? [] : [`${differing} answered differently`]),
  ];
  return parts.length === 0 ? undefined : `Questions: ${parts.join(", ")}. ${list} lists each one.`;
};

const questionLine = (question: QuestionDto): string => {
  const recommended = recommendedOption(question)?.label ?? "";
  switch (question.state) {
    case "open":
      return question.wait === true
        ? `${question.id}\topen\t${question.header}\t${question.question}\n\twaiting for the user's answer; you proposed: ${recommended}`
        : `${question.id}\topen\t${question.header}\t${question.question}\n\tworking on your recommendation: ${recommended}`;
    case "answered":
      return `${question.id}\tanswered\t${question.header}\t${question.question}\n\tthe user's answer: ${answerText(question)}${
        confirmsRecommendation(question)
          ? ` (${question.wait === true ? "what you proposed" : "your recommendation"}, confirmed)`
          : ` (you ${question.wait === true ? "proposed" : "recommended"}: ${recommended})`
      }`;
    case "withdrawn":
      return `${question.id}\twithdrawn\t${question.header}\t${question.question}`;
  }
};

const itemText = (item: InboxItemDto): string =>
  [
    `Question ${item.question.id} (${item.question.header}): ${item.question.question}`,
    `  you ${item.question.wait === true ? "proposed" : "recommended"}: ${recommendedOption(item.question)?.label ?? ""}`,
    `  the user's answer: ${answerText(item.question)}${item.question.wait === true && confirmsRecommendation(item.question) ? " (what you proposed: go on with it)" : ""}`,
  ].join("\n");

const numbered = (questions: readonly QuestionDto[]): string =>
  questions.length === 1
    ? `question ${questions[0]!.id}`
    : `questions ${questions.map((one) => one.id).join(", ")}`;

/** What `ask` tells the agent to do next: go on with its recommendations, unless a question is
 * one to wait for, which stops it until the user answers. */
const askedText = (questions: readonly QuestionDto[]): string => {
  const waited = questions.filter((one) => one.wait === true);
  if (waited.length === 0)
    return [
      `asked ${numbered(questions)}.`,
      "Do not wait for the answers: continue now, on your recommendations. The user answers in Corvi when they get to it;",
      "an answer that differs from your recommendation is announced at the end of a later Corvi tool result, and read with the read operation.",
      "An answer that confirms your recommendation is not announced: the read operation says how many questions are still open and how many were confirmed.",
    ].join(" ");
  return [
    `asked ${numbered(questions)}.`,
    `${waited.length === 1 ? `Question ${waited[0]!.id} waits` : `Questions ${waited.map((one) => one.id).join(", ")} wait`} for the user's answer:`,
    "do not act on your recommendation, and do not go on past it. Stop now: end your turn.",
    "Corvi tells you when the user answers, even when they confirm what you proposed; read the answer with the read operation.",
  ].join(" ");
};

/** The line above the unread items: answers that change what the agent worked on, and answers to
 * questions it stopped for, which it now goes on from. */
const unreadHeader = (items: readonly InboxItemDto[]): string => {
  if (items.every((item) => item.question.wait !== true))
    return `${items.length} ${items.length === 1 ? "answer differs" : "answers differ"} from what you were working on. Redo what ${items.length === 1 ? "it changes" : "they change"}:`;
  return `${items.length} ${items.length === 1 ? "answer" : "answers"} from the user. Go on from ${items.length === 1 ? "it" : "them"}, and redo what an answer that differs from your recommendation changes:`;
};

/** Whether the pane is `changeId`'s own: a change's pane, naming that change. */
const ownChange = (env: Readonly<Record<string, string | undefined>>, changeId: string): boolean => {
  const pane = paneRoleOf(env);
  return pane?.role === "change" && pane.changeId.trim() === changeId;
};

export const inboxAsk = operation({
  name: "inbox.ask",
  cliPath: ["inbox", "ask"],
  audience: { agent: "inbox" },
  summary: "ask the user questions, each with options and your recommendation, and go on working",
  scope: "change",
  parameters: Schema.Struct({
    questions: Schema.Union([Schema.Array(QuestionAskSchema), Schema.String]).annotate({
      description: `the questions, 1 to 4: each { question, header (a label of at most ${QUESTION_HEADER_LENGTH} characters), options: 2 to 4 of { label, description, recommended }, wait }, with recommended: true on exactly one option; do not add an 'other' option, the user can always answer in their own words. wait: true only for a question you cannot go on without, such as permission to go past a limit your step sets: you then stop until it is answered, and the recommendation is what you propose (on the command line: the list as JSON)`,
    }),
  }),
  cli: { text: "questions" },
  // Before any server is looked for: malformed JSON is the caller's mistake, not a failure to
  // reach Corvi.
  check: (params) => {
    const parsed = parsedAsks(params.questions);
    return "problem" in parsed ? parsed.problem : undefined;
  },
  run: async (context, params) => {
    const changeId = inChange(context);
    // The asker is the pane to tell about an answer: only when it asks for its own change.
    const session = ownChange(context.env, changeId) ? sessionFrom(context.env) : undefined;
    const { questions } = await context.client.questions.ask(changeId, {
      questions: asksOf(params.questions),
      ...(session === undefined ? {} : { session }),
    });
    return done({ questions }, askedText(questions));
  },
});

export const inboxRead = operation({
  name: "inbox.read",
  cliPath: ["inbox", "read"],
  audience: { agent: "inbox" },
  summary:
    "the user's answers you have not read yet, which this marks read, and how many questions are still open or confirmed",
  scope: "change",
  parameters: Schema.Struct({}),
  run: async (context) => {
    const changeId = inChange(context);
    const { items } = await context.client.questions.readInbox(changeId);
    // A courtesy on top of the read, which already marked its items read: never its failure.
    const standing = await context.client.questions
      .list(changeId)
      .then((view) => standingLine(view.questions, context.surface.invocation(inboxQuestions, {})))
      .catch(() => undefined);
    const unread =
      items.length === 0 ? "nothing unread" : [unreadHeader(items), "", ...items.map(itemText)].join("\n");
    return done(
      { items },
      standing === undefined ? unread : `${unread}${items.length === 0 ? "\n" : "\n\n"}${standing}`,
    );
  },
});

export const inboxQuestions = operation({
  name: "inbox.questions",
  cliPath: ["inbox", "questions"],
  audience: { agent: "inbox" },
  summary: "every question of this change, with what to work on for each",
  scope: "change",
  parameters: Schema.Struct({}),
  run: async (context) => {
    const view = await context.client.questions.list(inChange(context));
    return done(
      view,
      view.questions.length === 0 ? "no questions asked" : view.questions.map(questionLine).join("\n"),
    );
  },
});

export const inboxWithdraw = operation({
  name: "inbox.withdraw",
  cliPath: ["inbox", "withdraw"],
  audience: { agent: "inbox" },
  summary: "take back a question that no longer matters",
  scope: "change",
  parameters: Schema.Struct({
    id: Schema.Int.annotate({ description: "the question's number" }),
  }),
  cli: { positionals: ["id"] },
  run: async (context, params) => {
    const question = await context.client.questions.withdraw(inChange(context), params.id);
    return done(question, `withdrew question ${question.id}`);
  },
});

/** The extensions' half, for the harnesses whose turns come from their extension (pi, opencode):
 * a long poll for the notice to submit into this pane's own session. Not offered as a tool. */
export const inboxNext = operation({
  name: "inbox.next",
  cliPath: ["inbox", "next"],
  audience: "integration",
  summary: "the extension's long poll: the inbox notice to submit once this pane sits idle",
  scope: "change",
  parameters: Schema.Struct({}),
  run: async (context) => {
    const session = sessionFrom(context.env);
    if (session === undefined) {
      throw new CliFailure("inbox next runs in a Corvi pane (CORVI_SESSION_ID is not set)", EXIT.failure);
    }
    const result = await context.client.questions.next(inChange(context), session);
    return done(result, result.status === "notice" ? result.text : "none");
  },
});

export const INBOX_OPERATIONS = [inboxAsk, inboxRead, inboxQuestions, inboxWithdraw, inboxNext] as const;

/** The line a finished operation's output ends with while the change's agent has unread answers,
 * for a pane whose questions go through Corvi. None after `read` itself, for an operation that
 * acts on no change, or when the server cannot be asked: the notice is a courtesy on top of an
 * operation that already succeeded, never its failure. */
export const inboxNoticeFor = async (
  op: AnyOperation,
  context: Pick<OperationContext, "client" | "role" | "env" | "surface">,
): Promise<string | undefined> => {
  if (!questionsThroughCorvi(context.env) || context.role.role !== "change") return undefined;
  if (op.audience === "integration" || op.name === inboxRead.name) return undefined;
  // The inbox is the pane's own change's, whatever change this call named: the agent reads it
  // with a plain `read`, which acts on its own change.
  const pane = paneRoleOf(context.env);
  if (pane?.role !== "change") return undefined;
  const own = pane.changeId.trim();
  if (own === "") return undefined;
  try {
    const { unread } = await context.client.questions.unread(ChangeId.make(own));
    return unreadNotice(unread, context.surface.invocation(inboxRead, {}));
  } catch {
    return undefined;
  }
};
