/**
 * The change's questions on its dashboard: what its agent asked, answerable in place — the same
 * list the Questions page shows for this change. Hidden while the change has none.
 */
import { type JSX, useCallback, useEffect, useRef, useState } from "react";

import { ChangeId } from "@corvi/contracts/changes";
import type { ChangeQuestionsDto, QuestionDto } from "@corvi/contracts/questions";
import { gateFailureOf } from "../../app-root/sources/sourceOwner.ts";
import { useChangeClient, useSource, useSourceAvailability } from "../../app-root/sources/sources.ts";
import { QuestionsList } from "../../questions/QuestionsList.tsx";
import { useQuestionsEvent } from "../../questions/useQuestionsEvent.ts";

export function QuestionsCard({ changeId }: { changeId: string }): JSX.Element | null {
  const client = useChangeClient();
  const source = useSource();
  const availability = useSourceAvailability(source);
  const blocked = availability.status._tag !== "available";
  const generation = availability.generation;
  // null until the first answer, so the card does not appear before it has anything to say.
  const [questions, setQuestions] = useState<readonly QuestionDto[] | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const loadSeq = useRef(0);

  const load = useCallback((): void => {
    if (blocked) return;
    const seq = ++loadSeq.current;
    client.questions
      .list(ChangeId.make(changeId))
      .then((view) => {
        if (seq !== loadSeq.current) return;
        setQuestions(view.questions);
        setNotice(null);
      })
      .catch((error: unknown) => {
        if (seq !== loadSeq.current) return;
        if (gateFailureOf(error) !== undefined) return; // the banner explains, not this notice
        setNotice(error instanceof Error ? error.message : String(error));
      });
  }, [changeId, client, blocked, generation]);

  // A retargeted source's questions were never the new target's: drop them. Before the load
  // below, which runs in the same commit and whose answer this would otherwise discard.
  useEffect(() => {
    loadSeq.current += 1;
    setQuestions(null);
  }, [generation]);
  useEffect(load, [load]);
  useQuestionsEvent(source, load);
  /** The answers were taken: these are the questions now, whatever read is still on its way. */
  const sent = useCallback((view: ChangeQuestionsDto): void => {
    loadSeq.current += 1;
    setQuestions(view.questions);
  }, []);

  if (notice === null && (questions ?? []).length === 0) return null;

  return (
    <section className="widget questions" data-testid="questions-card">
      <h3>Questions</h3>
      {notice && <div className="summary">{notice}</div>}
      {(questions ?? []).length > 0 && (
        <QuestionsList
          client={client}
          source={source}
          changeId={changeId}
          questions={questions ?? []}
          onSent={sent}
        />
      )}
    </section>
  );
}
