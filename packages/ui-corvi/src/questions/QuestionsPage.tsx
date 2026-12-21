/**
 * The Questions page: the selected workspace's active changes, each with the questions its agent
 * asked. The agent is already working on its recommendations; here the user confirms them or
 * answers otherwise, whenever they get to it. A change whose agent cannot ask through Corvi is
 * listed too, with the reason, so a missing question is never a mystery.
 */
import { type JSX, useCallback, useEffect, useRef, useState } from "react";

import type { ChangeQuestionsDto, QuestionsOverviewDto } from "@corvi/contracts/questions";
import type { Platform } from "@corvi/terminals/model";
import { openQuestionsCardOf, seeOpenQuestionsCard } from "../app-root/remember.ts";
import { gateFailureOf } from "../app-root/sources/sourceOwner.ts";
import {
  changeKey,
  useSourceAvailability,
  useWorkspaceClient,
  useWorkspaceSource,
} from "../app-root/sources/sources.ts";
import type { TerminalWindow } from "../domain/terminal.ts";
import { inPageOrder, openCount } from "./model.ts";
import { QuestionsChangeCard } from "./QuestionsChangeCard.tsx";
import { useQuestionsEvent } from "./useQuestionsEvent.ts";
import { PageChrome } from "../app-root/ui/PageChrome.tsx";

export type QuestionsPageProps = {
  /** The workspace id on the server that hosts it (for a remote workspace, its remote id). */
  readonly workspace?: string;
  readonly onOpenChange: (source: string, changeId: string) => void;
  /** Every change's terminal windows, by `changeKey`: an open card shows its change's terminal. */
  readonly windows: Readonly<Record<string, readonly TerminalWindow[]>>;
  /** By source: whether its windows have been read. An empty list and no list are different. */
  readonly windowsKnown: Readonly<Record<string, boolean>>;
  /** The server's platform: the terminal's key chords. */
  readonly platform: Platform;
};

/** Which card is open before the user opened or closed one: the only change with something to
 * answer, when exactly one has; none otherwise. */
const defaultOpen = (overview: QuestionsOverviewDto | null): string | null => {
  const asking = (overview?.changes ?? []).filter((change) => openCount(change.questions) > 0);
  return asking.length === 1 ? (asking[0]?.id ?? null) : null;
};

export function QuestionsPage({
  workspace,
  onOpenChange,
  windows,
  windowsKnown,
  platform,
}: QuestionsPageProps): JSX.Element {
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

  // One card open at a time, remembered per page context so coming back finds it as it was.
  // The generation is in it too: a retargeted source's changes were never this one's.
  const context = `${changeKey(source, workspace ?? "")}\u0000${generation}`;
  const [chosen, setChosen] = useState<string | null | undefined>(() => openQuestionsCardOf(context));
  // The default is decided once, from the first list: answering the only open change's questions
  // must not fold its card under the user. A remembered change that is no longer listed (it was
  // completed or cancelled) gives way to the default too.
  useEffect(() => {
    if (overview === null) return;
    const listed = chosen === null || overview.changes.some((change) => change.id === chosen);
    if (chosen === undefined || !listed) setChosen(defaultOpen(overview));
  }, [chosen, overview]);
  const openId = chosen ?? null;
  const toggle = (changeId: string): void => {
    const next = openId === changeId ? null : changeId;
    seeOpenQuestionsCard(context, next);
    setChosen(next);
  };

  return (
    <div className="page questions-page" data-testid="questions-page">
      <PageChrome title="Questions" />
      <p className="hint questions-intro">
        What the agents of your changes asked. Each is already working on its recommendation: confirm it, or
        answer otherwise and the agent redoes what your answer changes.
      </p>
      {error && <div className="error-banner">{error}</div>}
      {overview !== null && overview.changes.length === 0 && (
        <p className="hint">No active changes in this workspace.</p>
      )}
      {inPageOrder(overview?.changes ?? []).map((change) => (
        <QuestionsChangeCard
          key={change.id}
          client={client}
          source={source}
          generation={generation}
          change={change}
          open={openId === change.id}
          onToggle={() => toggle(change.id)}
          onOpenChange={() => onOpenChange(source, change.id)}
          onSent={(view) => sent(change.id, view)}
          windows={windows[changeKey(source, change.id)] ?? []}
          windowsKnown={windowsKnown[source] ?? false}
          platform={platform}
          readOnly={blocked}
        />
      ))}
    </div>
  );
}
