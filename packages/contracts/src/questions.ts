/** A change's questions on the wire: what its agent asks through its `inbox` tool, what the
 * Questions page lists and answers, and what the agent reads back.
 *
 * A question is asked with a few options, one of them recommended, and the agent goes on working
 * on its recommendation. The user confirms that or answers otherwise whenever they like; only an
 * answer that changes what the agent is working on is something to tell it, as an inbox item. A
 * question asked to wait for (`wait`) is one the agent stops at: its first answer is an item, even
 * one that confirms the recommendation.
 * Questions and items belong to a change and live in its directory (`questions.json`). */
import { Schema } from "effect";

import { WorkflowQuestions } from "./changeWorkflow.ts";

/** The most questions one `ask` takes, and the options one question offers: the shape an agent
 * already knows from its harness's own question tool. */
export const QUESTIONS_PER_ASK = 4;
export const OPTIONS_PER_QUESTION = { min: 2, max: 4 } as const;
/** How long a question's short label may be. */
export const QUESTION_HEADER_LENGTH = 12;

export const QuestionOptionSchema = Schema.Struct({
  label: Schema.String,
  /** What choosing it means, and what it costs. */
  description: Schema.String,
  /** The one option the agent works on until the user says otherwise. */
  recommended: Schema.optionalKey(Schema.Boolean),
});
export type QuestionOptionDto = typeof QuestionOptionSchema.Type;

/** `open`: asked, and the agent works on its recommendation. `answered`: the user confirmed it or
 * answered otherwise. `withdrawn`: the agent said it no longer matters. */
export const QuestionState = Schema.Literals(["open", "answered", "withdrawn"]);
export type QuestionState = typeof QuestionState.Type;

/** The user's answer: one of the question's options, by its label, or their own words. */
export const QuestionAnswerSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("option"), label: Schema.String, at: Schema.String }),
  Schema.Struct({ kind: Schema.Literal("text"), text: Schema.String, at: Schema.String }),
]);
export type QuestionAnswerDto = typeof QuestionAnswerSchema.Type;

/** A pane's identity, as its environment carries it (`CORVI_SESSION_ID`,
 * `CORVI_SESSION_INCARNATION`): the pane that asked, which is the one told about an answer. */
export const QuestionSessionSchema = Schema.Struct({
  sessionId: Schema.String,
  incarnation: Schema.Number,
});
export type QuestionSessionDto = typeof QuestionSessionSchema.Type;

export const QuestionSchema = Schema.Struct({
  /** Its number within the change, from 1, in the order asked: never reused. */
  id: Schema.Number,
  question: Schema.String,
  /** A short label for it. */
  header: Schema.String,
  options: Schema.Array(QuestionOptionSchema),
  /** The agent stopped for the answer instead of going on with its recommendation. */
  wait: Schema.optionalKey(Schema.Boolean),
  state: QuestionState,
  answer: Schema.optionalKey(QuestionAnswerSchema),
  asker: Schema.optionalKey(QuestionSessionSchema),
  createdAt: Schema.String,
  updatedAt: Schema.String,
});
export type QuestionDto = typeof QuestionSchema.Type;

/** One question as an agent asks it. Exactly one option is recommended. `wait`: the agent stops
 * until the user answers, for a question it cannot go on without (permission to go past a limit
 * its step sets); the recommendation is then what it proposes. */
export const QuestionAskSchema = Schema.Struct({
  question: Schema.String,
  header: Schema.String,
  options: Schema.Array(QuestionOptionSchema),
  wait: Schema.optionalKey(Schema.Boolean),
});
export type QuestionAskDto = typeof QuestionAskSchema.Type;

export const QuestionsAskRequestSchema = Schema.Struct({
  questions: Schema.Array(QuestionAskSchema),
  session: Schema.optionalKey(QuestionSessionSchema),
});
export type QuestionsAskRequestDto = typeof QuestionsAskRequestSchema.Type;

export const QuestionsAskedSchema = Schema.Struct({ questions: Schema.Array(QuestionSchema) });
export type QuestionsAskedDto = typeof QuestionsAskedSchema.Type;

/** The user's answer to one question, as the page sends it. */
export const QuestionAnswerInputSchema = Schema.Union([
  Schema.Struct({ id: Schema.Number, kind: Schema.Literal("option"), label: Schema.String }),
  Schema.Struct({ id: Schema.Number, kind: Schema.Literal("text"), text: Schema.String }),
]);
export type QuestionAnswerInputDto = typeof QuestionAnswerInputSchema.Type;

/** The answers the user sends for one change, together: the agent is told of them once. */
export const QuestionsAnswerRequestSchema = Schema.Struct({
  answers: Schema.Array(QuestionAnswerInputSchema),
});
export type QuestionsAnswerRequestDto = typeof QuestionsAnswerRequestSchema.Type;

/** A change's questions, and how many answers its agent has not read yet. */
export const ChangeQuestionsSchema = Schema.Struct({
  questions: Schema.Array(QuestionSchema),
  unread: Schema.Number,
});
export type ChangeQuestionsDto = typeof ChangeQuestionsSchema.Type;

/** Something Corvi tells a change's agent. `answer`: the user answered a question otherwise than
 * the agent was working on, or answered one the agent waits for. */
export const InboxItemKind = Schema.Literals(["answer"]);
export type InboxItemKind = typeof InboxItemKind.Type;

/** One inbox item as the agent reads it, with the question as it stands now. */
export const InboxItemSchema = Schema.Struct({
  id: Schema.Number,
  kind: InboxItemKind,
  question: QuestionSchema,
  createdAt: Schema.String,
});
export type InboxItemDto = typeof InboxItemSchema.Type;

/** What `inbox read` answers: the items that were unread, now read. */
export const InboxReadSchema = Schema.Struct({ items: Schema.Array(InboxItemSchema) });
export type InboxReadDto = typeof InboxReadSchema.Type;

/** How many items a change's agent has not read: what a tool result's notice is made from. */
export const InboxUnreadSchema = Schema.Struct({ unread: Schema.Number });
export type InboxUnreadDto = typeof InboxUnreadSchema.Type;

/** How to read the inbox, as a notice delivered into a pane spells it: the tool, and the command
 * beside it. */
export const INBOX_READ_WITH = "the Corvi inbox tool's read operation (`corvi inbox read`)";

/** The longest `inbox next` parks before it answers "nothing yet", in seconds: below the five
 * minutes Node's `fetch` waits for response headers. The caller re-issues. */
export const INBOX_LONG_POLL_SECONDS = 240;

/** What `inbox next` answers a harness's extension: a notice to submit as a turn of its own
 * session, now that the session sits idle with unread answers nobody told it about, or nothing
 * yet. A notice is handed out once. */
export const InboxNextSchema = Schema.Union([
  Schema.Struct({ status: Schema.Literal("notice"), text: Schema.String }),
  Schema.Struct({ status: Schema.Literal("none") }),
]);
export type InboxNextDto = typeof InboxNextSchema.Type;

/** Whether a change's agent can ask through Corvi at all: its workflow says `corvi`, says
 * `harness` (or nothing), or the change has no workflow. */
export const QuestionsMode = Schema.Union([WorkflowQuestions, Schema.Literal("no-workflow")]);
export type QuestionsMode = typeof QuestionsMode.Type;

/** An agent window of a change, by its id and what the navigation calls it. */
export const QuestionsWindowSchema = Schema.Struct({ id: Schema.String, label: Schema.String });
export type QuestionsWindowDto = typeof QuestionsWindowSchema.Type;

/** One active change on the Questions page. */
export const QuestionsOverviewChangeSchema = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  mode: QuestionsMode,
  questions: Schema.Array(QuestionSchema),
  /** The agent windows opened under the other setting: where their questions go was fixed when
   * they opened, so they follow `mode` only once restarted. Absent when there are none. */
  staleWindows: Schema.optionalKey(Schema.Array(QuestionsWindowSchema)),
});
export type QuestionsOverviewChangeDto = typeof QuestionsOverviewChangeSchema.Type;

/** The Questions page: a workspace's active changes with their questions, and how many are
 * still open across them (the sidebar's count). */
export const QuestionsOverviewSchema = Schema.Struct({
  changes: Schema.Array(QuestionsOverviewChangeSchema),
  open: Schema.Number,
});
export type QuestionsOverviewDto = typeof QuestionsOverviewSchema.Type;

/** The option a question recommends: the one its agent works on while it is open. */
export const recommendedOption = (question: {
  readonly options: readonly QuestionOptionDto[];
}): QuestionOptionDto | undefined => question.options.find((option) => option.recommended === true);

/** What the agent is to work on for a question, as text: the user's answer once there is one,
 * the recommended option's label until then. */
export const effectiveAnswer = (
  question: Pick<QuestionDto, "options" | "answer">,
): { readonly kind: "option"; readonly label: string } | { readonly kind: "text"; readonly text: string } => {
  const answer = question.answer;
  if (answer === undefined) return { kind: "option", label: recommendedOption(question)?.label ?? "" };
  return answer.kind === "option"
    ? { kind: "option", label: answer.label }
    : { kind: "text", text: answer.text };
};

/** The one line an agent is shown when its inbox has unread items; undefined when it has none.
 * `read` is how its surface spells the way to read them. */
export const unreadNotice = (unread: number, read: string): string | undefined =>
  unread <= 0
    ? undefined
    : `Inbox: ${unread} unread ${unread === 1 ? "answer" : "answers"} from the user. Read ${unread === 1 ? "it" : "them"} with ${read}.`;

/** The environment variable a pane carries when its questions go through Corvi. The server sets
 * it on every pane of a change whose workflow says `questions: corvi`, when the pane opens; a
 * pane without it asks the way its harness does. The integrations that load outside Corvi's
 * module graph (pi's and opencode's `inbox-core`, the Claude plugin's hook) spell it out. */
export const QUESTIONS_ENV = "CORVI_QUESTIONS";

/** Whether a pane with this environment sends its questions through Corvi. */
export const questionsThroughCorvi = (env: Readonly<Record<string, string | undefined>>): boolean =>
  env[QUESTIONS_ENV] === "corvi";
