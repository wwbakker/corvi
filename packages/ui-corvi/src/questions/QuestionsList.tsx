/**
 * One change's questions, answerable in place: each with its options, the agent's recommendation
 * selected until the user says otherwise, and a field for an answer in their own words. The
 * selections are a draft until "Send answers", which sends them together so the agent is told
 * once. The drafts are kept outside the list (`drafts.ts`), so leaving the page does not lose
 * them. An answered question folds to one line, question and answer, and opens again to change
 * it.
 */
import { type JSX, useId, useMemo, useState } from "react";

import type { CorviClient } from "@corvi/client";
import { ChangeId } from "@corvi/contracts/changes";
import { recommendedOption, type ChangeQuestionsDto, type QuestionDto } from "@corvi/contracts/questions";
import { ChevronDownIcon } from "../app-root/ui/icons.tsx";
import { useDrafts } from "./drafts.ts";
import { answersToSend, answerText, draftOf, foldsByDefault, openCount, type Draft } from "./model.ts";

const STATE_TEXT = {
  open: "open · the agent is working on its recommendation",
  answered: "answered",
  withdrawn: "withdrawn by the agent",
} as const;

/** How a question stands, in words: an open one the agent waits for has stopped it. */
const stateText = (question: QuestionDto): string =>
  question.state === "open" && question.wait === true
    ? "open · the agent has stopped and waits for your answer"
    : STATE_TEXT[question.state];

/** A question folded to one line: what was asked, and what it was answered. Opens on a click. */
function FoldedQuestion({
  question,
  onUnfold,
}: {
  question: QuestionDto;
  onUnfold: () => void;
}): JSX.Element {
  const withdrawn = question.state === "withdrawn";
  return (
    <button
      type="button"
      className={`question folded ${question.state}`}
      aria-expanded={false}
      aria-label={`${question.question} ${withdrawn ? "withdrawn" : `answered: ${answerText(draftOf(question))}`}`}
      onClick={onUnfold}
    >
      <span className="question-chevron" aria-hidden="true">
        <ChevronDownIcon title="" />
      </span>
      <span className="question-number">#{question.id}</span>
      <span className="badge">{question.header}</span>
      <span className="question-text">{question.question}</span>
      <span className="question-answer">
        {withdrawn ? "withdrawn" : `→ ${answerText(draftOf(question))}`}
      </span>
    </button>
  );
}

function Question({
  question,
  draft,
  own,
  disabled,
  onDraft,
  onFold,
}: {
  question: QuestionDto;
  draft: Draft;
  /** What the own-answer field holds, also while an option is selected. */
  own: string;
  disabled: boolean;
  onDraft: (draft: Draft) => void;
  /** Fold it back to one line; absent while it has to stay open. */
  onFold: (() => void) | undefined;
}): JSX.Element {
  const name = useId();
  const withdrawn = question.state === "withdrawn";
  const recommended = recommendedOption(question)?.label;
  return (
    <fieldset className={`question ${question.state}`} disabled={disabled || withdrawn}>
      <legend>
        {onFold !== undefined && (
          <button
            type="button"
            className="question-chevron open"
            aria-expanded={true}
            aria-label="Fold the question"
            onClick={onFold}
          >
            <ChevronDownIcon title="" />
          </button>
        )}
        <span className="badge">{question.header}</span>
        <span className="question-text">{question.question}</span>
      </legend>
      <p className="question-state">
        #{question.id} · {stateText(question)}
      </p>
      {question.options.map((option) => (
        <label className="question-option" key={option.label}>
          <input
            type="radio"
            name={name}
            checked={draft.kind === "option" && draft.label === option.label}
            onChange={() => onDraft({ kind: "option", label: option.label })}
          />
          <span className="question-option-body">
            <span className="question-option-label">
              {option.label}
              {option.label === recommended && <em className="question-recommended">recommended</em>}
            </span>
            {option.description !== "" && <span className="hint">{option.description}</span>}
          </span>
        </label>
      ))}
      <label className="question-option own">
        <input
          type="radio"
          name={name}
          aria-label="Your own answer"
          checked={draft.kind === "text"}
          onChange={() => onDraft({ kind: "text", text: own })}
        />
        <input
          type="text"
          className="question-own"
          aria-label={`Your own answer to: ${question.question}`}
          placeholder="Your own answer"
          value={own}
          onFocus={() => {
            if (draft.kind !== "text") onDraft({ kind: "text", text: own });
          }}
          onChange={(event) => onDraft({ kind: "text", text: event.target.value })}
        />
      </label>
    </fieldset>
  );
}

/** What the own-answer field starts from: the draft's text, else the sent answer's own words. */
const ownTextOf = (draft: Draft, answered: Draft): string =>
  draft.kind === "text" ? draft.text : answered.kind === "text" ? answered.text : "";

export function QuestionsList({
  client,
  source,
  changeId,
  questions,
  onSent,
}: {
  client: CorviClient;
  /** The change's source (`""` for the local server): drafts are kept per source and change. */
  source: string;
  changeId: string;
  questions: readonly QuestionDto[];
  /** After the answers were taken, with the change's questions as the server now has them: the
   * owner shows those at once, so the selections never fall back to what they were before. */
  onSent: (view: ChangeQuestionsDto) => void;
}): JSX.Element {
  const { selections, ownTexts, set, clear } = useDrafts(source, changeId);
  // The folded questions the user opened: open until they fold them again, or leave.
  const [unfolded, setUnfolded] = useState<ReadonlySet<number>>(new Set());
  const [sending, setSending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const { answers, incomplete } = useMemo(
    () => answersToSend(questions, selections),
    [questions, selections],
  );
  const open = openCount(questions);

  const unfold = (id: number, value: boolean): void =>
    setUnfolded((current) => {
      const next = new Set(current);
      if (value) next.add(id);
      else next.delete(id);
      return next;
    });

  const send = async (): Promise<void> => {
    setSending(true);
    setProblem(null);
    try {
      const view = await client.questions.answer(ChangeId.make(changeId), answers);
      // The server's answers are the selections now: a kept draft would read as an unsent change.
      // The owner takes them in the same render the drafts go, so nothing shows in between.
      onSent(view);
      clear();
      setUnfolded(new Set());
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error));
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="questions-list">
      {questions.map((question) => {
        const touched = selections.get(question.id);
        const draft = touched ?? draftOf(question);
        const folds = foldsByDefault(question, touched);
        if (folds && !unfolded.has(question.id)) {
          return (
            <FoldedQuestion
              key={question.id}
              question={question}
              onUnfold={() => unfold(question.id, true)}
            />
          );
        }
        return (
          <Question
            key={question.id}
            question={question}
            draft={draft}
            own={ownTexts.get(question.id) ?? ownTextOf(draft, draftOf(question))}
            disabled={sending}
            onDraft={(next) => {
              // What the user is editing stays open, even when it comes back to its answer.
              if (question.state !== "open" && !unfolded.has(question.id)) unfold(question.id, true);
              set(question.id, next);
            }}
            onFold={folds ? () => unfold(question.id, false) : undefined}
          />
        );
      })}
      {problem && <div className="error-banner">{problem}</div>}
      <div className="questions-send">
        <span className="hint">
          {incomplete
            ? "An own answer is still empty."
            : answers.length === 0
              ? "Every question is answered. Change a selection to answer again."
              : open > 0
                ? `Sends ${answers.length} ${answers.length === 1 ? "answer" : "answers"}: an untouched question confirms the agent's recommendation.`
                : `Sends ${answers.length} changed ${answers.length === 1 ? "answer" : "answers"} to the agent.`}
        </span>
        <button
          type="button"
          className="primary"
          disabled={sending || incomplete || answers.length === 0}
          onClick={() => void send()}
        >
          Send answers
        </button>
      </div>
    </div>
  );
}
