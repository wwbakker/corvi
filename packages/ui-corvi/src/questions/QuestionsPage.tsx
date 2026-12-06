/**
 * The Questions page: the selected workspace's active changes, each with the questions its agent
 * asked. The agent is already working on its recommendations; here the user confirms them or
 * answers otherwise, whenever they get to it. A change whose agent cannot ask through Corvi is
 * listed too, with the reason, so a missing question is never a mystery.
 */
import { type JSX, useCallback, useEffect, useRef, useState } from "react";

import type { ChangeQuestionsDto, QuestionsOverviewDto } from "@corvi/contracts/questions";
import { gateFailureOf } from "../app-root/sources/sourceOwner.ts";
import {
  useSourceAvailability,
  useWorkspaceClient,
  useWorkspaceSource,
} from "../app-root/sources/sources.ts";
import { inPageOrder, openCount, whyNoQuestions } from "./model.ts";
import { QuestionsList } from "./QuestionsList.tsx";
import { useQuestionsEvent } from "./useQuestionsEvent.ts";

export type QuestionsPageProps = {
  /** The workspace id on the server that hosts it (for a remote workspace, its remote id). */
  readonly workspace?: string;
  readonly onOpenChange: (source: string, changeId: string) => void;
};

export function QuestionsPage({ workspace, onOpenChange }: QuestionsPageProps): JSX.Element {
  const client = useWorkspaceClient();
  const source = useWorkspaceSource();
  const [overview, setOverview] = useState<QuestionsOverviewDto | null>(null);
  const [error, setError] = useState<string | null>(null);

  const availability = useSourceAvailability(source);
  const blocked = availability.status._tag !== "available";
  const generation = availability.generation;
  // The newest read wins: one for another workspace, or an older one answering late, is dropped.
  const loadSeq = useRef(0);

  const load = useCallback((): void => {
    if (blocked) return;
    const seq = ++loadSeq.current;
    client.questions
      .overview(workspace)
      .then((next) => {
        if (seq !== loadSeq.current) return;
        setOverview(next);
        setError(null);
      })
      .catch((cause: unknown) => {
        if (seq !== loadSeq.current) return;
        if (gateFailureOf(cause) !== undefined) return; // the banner explains, not this one
        setError(cause instanceof Error ? cause.message : String(cause));
      });
  }, [client, workspace, blocked, generation]);
  // Another workspace's (or a retargeted source's) changes were never this one's: drop them,
  // before the load below, which runs in the same commit.
  useEffect(() => {
    loadSeq.current += 1;
    setOverview(null);
  }, [workspace, generation]);
  useEffect(load, [load]);
  useQuestionsEvent(source, load);
  /** A change's answers were taken: its questions are these now, and the rest is read again (the
   * count of open ones, the order). */
  const sent = useCallback(
    (changeId: string, view: ChangeQuestionsDto): void => {
      setOverview((current) =>
        current === null
          ? current
          : {
              ...current,
              changes: current.changes.map((change) =>
                change.id === changeId ? { ...change, questions: view.questions } : change,
              ),
            },
      );
      load();
    },
    [load],
  );

  return (
    <div className="page questions-page" data-testid="questions-page">
      <header>
        <h2>Questions</h2>
      </header>
      <p className="hint questions-intro">
        What the agents of your changes asked. Each is already working on its recommendation: confirm it, or
        answer otherwise and the agent redoes what your answer changes.
      </p>
      {error && <div className="error-banner">{error}</div>}
      {overview !== null && overview.changes.length === 0 && (
        <p className="hint">No active changes in this workspace.</p>
      )}
      {inPageOrder(overview?.changes ?? []).map((change) => {
        const why = whyNoQuestions(change.mode);
        const open = openCount(change.questions);
        return (
          <section className="widget questions-change" key={change.id} data-change={change.id}>
            <h3>
              <button type="button" className="link" onClick={() => onOpenChange(source, change.id)}>
                {change.title}
              </button>
              {open > 0 && <span className="badge warn">{open} open</span>}
            </h3>
            {why !== undefined && <p className="hint">{why}</p>}
            {change.questions.length > 0 ? (
              <QuestionsList
                client={client}
                changeId={change.id}
                questions={change.questions}
                onSent={(view) => sent(change.id, view)}
              />
            ) : (
              why === undefined && <p className="hint">Its agent has asked nothing yet.</p>
            )}
          </section>
        );
      })}
    </div>
  );
}
