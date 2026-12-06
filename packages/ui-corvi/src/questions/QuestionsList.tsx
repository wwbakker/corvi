/**
 * One change's questions, answerable in place: each with its options, the agent's recommendation
 * selected until the user says otherwise, and a field for an answer in their own words. The
 * selections are a draft until "Send answers", which sends them together so the agent is told
 * once. Shared by the Questions page and the change's dashboard card.
 */
import { type JSX, useEffect, useId, useMemo, useState } from "react";

import type { CorviClient } from "@corvi/client";
import { ChangeId } from "@corvi/contracts/changes";
import { recommendedOption, type ChangeQuestionsDto, type QuestionDto } from "@corvi/contracts/questions";
import { answersToSend, draftOf, openCount, type Draft } from "./model.ts";

const STATE_TEXT = {
  open: "open · the agent is working on its recommendation",
  answered: "answered",
  withdrawn: "withdrawn by the agent",
} as const;

function Question({
  question,
  draft,
  disabled,
  onDraft,
}: {
  question: QuestionDto;
  draft: Draft;
  disabled: boolean;
  onDraft: (draft: Draft) => void;
}): JSX.Element {
  const name = useId();
  const withdrawn = question.state === "withdrawn";
  const recommended = recommendedOption(question)?.label;
  // What the own-answer field holds while an option is selected: kept, so switching back and
  // forth does not lose what was typed.
  const [own, setOwn] = useState(draft.kind === "text" ? draft.text : "");
  useEffect(() => {
    if (draft.kind === "text") setOwn(draft.text);
  }, [draft]);
  return (
    <fieldset className={`question ${question.state}`} disabled={disabled || withdrawn}>
      <legend>
        <span className="badge">{question.header}</span>
        <span className="question-text">{question.question}</span>
      </legend>
      <p className="question-state">
        #{question.id} · {STATE_TEXT[question.state]}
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
          onChange={(event) => {
            setOwn(event.target.value);
            onDraft({ kind: "text", text: event.target.value });
          }}
        />
      </label>
    </fieldset>
  );
}

export function QuestionsList({
  client,
  changeId,
  questions,
  onSent,
}: {
  client: CorviClient;
  changeId: string;
  questions: readonly QuestionDto[];
  /** After the answers were taken, with the change's questions as the server now has them: the
   * owner shows those at once, so the selections never fall back to what they were before. */
  onSent: (view: ChangeQuestionsDto) => void;
}): JSX.Element {
  const [drafts, setDrafts] = useState<ReadonlyMap<number, Draft>>(new Map());
  const [sending, setSending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const { answers, incomplete } = useMemo(() => answersToSend(questions, drafts), [questions, drafts]);
  const open = openCount(questions);

  const send = async (): Promise<void> => {
    setSending(true);
    setProblem(null);
    try {
      const view = await client.questions.answer(ChangeId.make(changeId), answers);
      // The server's answers are the selections now: a kept draft would read as an unsent change.
      // The owner takes them in the same render the drafts go, so nothing shows in between.
      onSent(view);
      setDrafts(new Map());
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error));
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="questions-list">
      {questions.map((question) => (
        <Question
          key={question.id}
          question={question}
          draft={drafts.get(question.id) ?? draftOf(question)}
          disabled={sending}
          onDraft={(draft) => setDrafts((current) => new Map(current).set(question.id, draft))}
        />
      ))}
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
