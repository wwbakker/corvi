/** The Questions page's own rules: what a question shows as selected, which answers a "Send
 * answers" sends, and what to say of a change whose agent cannot ask through Corvi. Pure. */
import {
  effectiveAnswer,
  type QuestionAnswerInputDto,
  type QuestionDto,
  type QuestionsMode,
  type QuestionsOverviewChangeDto,
} from "@corvi/contracts/questions";

/** What the user has selected for a question, before it is sent. */
export type Draft =
  { readonly kind: "option"; readonly label: string } | { readonly kind: "text"; readonly text: string };

/** What a question shows as selected until the user touches it: their answer once there is one,
 * the agent's recommendation until then. */
export const draftOf = (question: QuestionDto): Draft => effectiveAnswer(question);

/** Whether two selections say the same: an own answer compares without its surrounding space. */
const sameDraft = (one: Draft, other: Draft): boolean =>
  one.kind === "option"
    ? other.kind === "option" && other.label === one.label
    : other.kind === "text" && other.text.trim() === one.text.trim();

/** What sending would send, and whether it can be sent. An open question is always sent: an
 * untouched one confirms the recommendation. An answered one is sent only when its selection
 * moved. An own answer left empty holds everything back, so half a batch never reaches the agent. */
export const answersToSend = (
  questions: readonly QuestionDto[],
  drafts: ReadonlyMap<number, Draft>,
): { readonly answers: readonly QuestionAnswerInputDto[]; readonly incomplete: boolean } => {
  const answers: QuestionAnswerInputDto[] = [];
  let incomplete = false;
  for (const question of questions) {
    if (question.state === "withdrawn") continue;
    const draft = drafts.get(question.id) ?? draftOf(question);
    if (question.state === "answered" && sameDraft(draft, draftOf(question))) continue;
    if (draft.kind === "text" && draft.text.trim() === "") {
      incomplete = true;
      continue;
    }
    answers.push(
      draft.kind === "option"
        ? { id: question.id, kind: "option", label: draft.label }
        : { id: question.id, kind: "text", text: draft.text.trim() },
    );
  }
  return { answers, incomplete };
};

/** Whether a question shows folded to one line: a withdrawn one always (nothing can be sent for
 * it), an answered one while nothing unsent is in it. An open question, or one whose selection
 * moved since its answer, stays unfolded so what still has to be sent is in view. */
export const foldsByDefault = (question: QuestionDto, draft: Draft | undefined): boolean =>
  question.state === "withdrawn" ||
  (question.state === "answered" && (draft === undefined || sameDraft(draft, draftOf(question))));

/** The answer as one line of text: the chosen option's label, or the user's own words. */
export const answerText = (draft: Draft): string => (draft.kind === "option" ? draft.label : draft.text);

export const openCount = (questions: readonly QuestionDto[]): number =>
  questions.filter((question) => question.state === "open").length;

/** The page's order: the changes with something to answer first, then those with questions, then
 * the rest; the server's order within each. */
export const inPageOrder = (
  changes: readonly QuestionsOverviewChangeDto[],
): readonly QuestionsOverviewChangeDto[] => {
  const rank = (change: QuestionsOverviewChangeDto): number =>
    openCount(change.questions) > 0 ? 0 : change.questions.length > 0 ? 1 : 2;
  return [...changes].sort((one, other) => rank(one) - rank(other));
};

/** Why a change will receive no questions; undefined when it can. */
export const whyNoQuestions = (mode: QuestionsMode): string | undefined => {
  switch (mode) {
    case "corvi":
      return undefined;
    case "harness":
      return "This change will receive no questions: its workflow does not say “questions: corvi”, so its agent asks in its own terminal.";
    case "no-workflow":
      return "This change will receive no questions: it has no workflow, so its agent asks in its own terminal.";
  }
};

/** What to say of the agent windows a change of the setting did not reach: where their questions
 * go was fixed when they opened. Undefined when there are none. */
export const staleWindowsLine = (
  mode: QuestionsMode,
  windows: readonly { readonly label: string }[] | undefined,
): string | undefined => {
  if (windows === undefined || windows.length === 0) return undefined;
  const names = windows.map((window) => `“${window.label}”`).join(", ");
  const where = mode === "corvi" ? "through Corvi" : "in their own terminal";
  return windows.length === 1
    ? `The agent window ${names} was opened before this setting: restart it to ask ${where}.`
    : `The agent windows ${names} were opened before this setting: restart them to ask ${where}.`;
};
