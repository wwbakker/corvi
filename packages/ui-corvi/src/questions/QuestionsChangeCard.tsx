/**
 * One change on the Questions page: a header that says how many of its questions wait for an
 * answer, folded until the user opens it. Open, it is split: the questions on the left, and on
 * the right what they came out of — the terminal of the agent that asked, or the change's plan —
 * so a question is answered with its context in view. The page keeps one card open at a time,
 * so at most one terminal is attached.
 */
import { type JSX, useEffect, useId, useLayoutEffect, useRef, useState } from "react";

import type { CorviClient } from "@corvi/client";
import { ChangeId } from "@corvi/contracts/changes";
import type { ChangeQuestionsDto, QuestionDto, QuestionsOverviewChangeDto } from "@corvi/contracts/questions";
import type { Platform } from "@corvi/terminals/model";
import { SourceContext } from "../app-root/sources/sources.ts";
import { useTerminal } from "../app-root/state.ts";
import { terminalPage } from "../app-root/terminalPage.ts";
import { useTerminalSlot } from "../app-root/terminalSlotContext.ts";
import { ChevronDownIcon } from "../app-root/ui/icons.tsx";
import { PlanPage } from "../change-page/client/PlanPage.tsx";
import type { TerminalWindow } from "../domain/terminal.ts";
import { openCount, staleWindowsLine, whyNoQuestions } from "./model.ts";
import { QuestionsList } from "./QuestionsList.tsx";

type ContextTab = "terminal" | "plan";

/** The pane to show beside the questions: the one that asked the newest open question, else the
 * newest question's asker, while that pane still exists; otherwise the change's active pane. */
export const contextPaneOf = (
  questions: readonly QuestionDto[],
  windows: readonly TerminalWindow[],
): string | null => {
  const panes = new Set(windows.flatMap((window) => window.panes));
  const newestFirst = [...questions].reverse();
  const asked = [...newestFirst.filter((question) => question.state === "open"), ...newestFirst]
    .map((question) => question.asker?.sessionId)
    .find((pane) => pane !== undefined && panes.has(pane));
  if (asked !== undefined) return asked;
  const active = windows.find((window) => window.active) ?? windows[0];
  return active?.activePane ?? active?.id ?? null;
};

function ContextTerminal({
  client,
  source,
  changeId,
  questions,
  windows,
  windowsKnown,
  platform,
}: {
  client: CorviClient;
  source: string;
  changeId: string;
  questions: readonly QuestionDto[];
  windows: readonly TerminalWindow[];
  /** Whether the windows have been read: until then "no terminal" is not known. */
  windowsKnown: boolean;
  platform: Platform;
}): JSX.Element {
  const { Pane } = useTerminalSlot();
  const hasWindows = windows.length > 0;
  const terminal = useTerminal(source, changeId, false, hasWindows);
  // The pane takes the keyboard when its socket arrives, which is right on the terminal page and
  // wrong here: the user may be typing an answer beside it. What had the focus just before keeps
  // it. Layout effects run before the pane's own effect focuses it, passive ones after.
  // The pane's mount focuses it too: the guard runs again when it appears.
  const shown = windowsKnown && hasWindows;
  const host = useRef<HTMLDivElement>(null);
  const before = useRef<Element | null>(null);
  useLayoutEffect(() => {
    before.current = document.activeElement;
  }, [terminal.url, shown]);
  useEffect(() => {
    const previous = before.current;
    const outside =
      previous instanceof HTMLElement && previous !== document.body && !host.current?.contains(previous);
    if (outside && previous.isConnected && host.current?.contains(document.activeElement)) previous.focus();
  }, [terminal.url, shown]);
  if (!windowsKnown) return <p className="hint">loading…</p>;
  if (!hasWindows) return <p className="hint">This change has no terminal open.</p>;
  return (
    <div className="terminal-host questions-terminal" ref={host}>
      <Pane
        owner={{
          role: "change",
          changeId,
          attach: async (upload) =>
            (await client.terminals.attach(ChangeId.make(changeId), upload.name, upload.blob)).path,
        }}
        url={terminal.url}
        sessionId={contextPaneOf(questions, windows)}
        error={terminal.error}
        unavailable={terminal.unavailable}
        visible={true}
        platform={platform}
        page={terminalPage}
      />
    </div>
  );
}

export function QuestionsChangeCard({
  client,
  source,
  generation,
  change,
  open,
  onToggle,
  onOpenChange,
  onSent,
  windows,
  windowsKnown,
  platform,
  readOnly,
}: {
  client: CorviClient;
  source: string;
  /** The source's target generation: the plan's cached text is keyed by it. */
  generation: string;
  change: QuestionsOverviewChangeDto;
  /** Whether the card is the page's open one. */
  open: boolean;
  onToggle: () => void;
  onOpenChange: () => void;
  onSent: (view: ChangeQuestionsDto) => void;
  /** The change's terminal windows. */
  windows: readonly TerminalWindow[];
  /** Whether the change's source has had its windows read. */
  windowsKnown: boolean;
  platform: Platform;
  /** The source cannot be reached: the plan is read, not edited. */
  readOnly: boolean;
}): JSX.Element {
  const bodyId = useId();
  const [tab, setTab] = useState<ContextTab>("terminal");
  const why = whyNoQuestions(change.mode);
  const stale = staleWindowsLine(change.mode, change.staleWindows);
  const pending = openCount(change.questions);
  const total = change.questions.length;

  return (
    <section className={`widget questions-change${open ? " open" : ""}`} data-change={change.id}>
      <h3 className="questions-change-header">
        <button
          type="button"
          className="questions-change-toggle"
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={onToggle}
        >
          <span className="question-chevron" aria-hidden="true">
            <ChevronDownIcon title="" />
          </span>
          <span className="questions-change-title">{change.title}</span>
          <span className={`badge${pending > 0 ? " warn" : ""}`}>
            {pending} open · {total} total
          </span>
        </button>
        <button type="button" className="link questions-change-open" onClick={onOpenChange}>
          Open change
        </button>
      </h3>
      {open && (
        <div className="questions-change-body" id={bodyId}>
          <div className="questions-change-questions">
            {why !== undefined && <p className="hint">{why}</p>}
            {stale !== undefined && <p className="hint">{stale}</p>}
            {total > 0 ? (
              <QuestionsList
                client={client}
                source={source}
                changeId={change.id}
                questions={change.questions}
                onSent={onSent}
              />
            ) : (
              why === undefined && <p className="hint">Its agent has asked nothing yet.</p>
            )}
          </div>
          <div className="questions-change-context">
            <nav className="tabs" aria-label={`Context of ${change.title}`}>
              {(["terminal", "plan"] as const).map((one) => (
                <button
                  key={one}
                  type="button"
                  className={tab === one ? "tab current" : "tab"}
                  aria-current={tab === one ? "page" : undefined}
                  onClick={() => setTab(one)}
                >
                  {one === "terminal" ? "Terminal" : "Plan"}
                </button>
              ))}
            </nav>
            <div className="questions-change-context-view">
              {tab === "terminal" ? (
                <ContextTerminal
                  client={client}
                  source={source}
                  changeId={change.id}
                  questions={change.questions}
                  windows={windows}
                  windowsKnown={windowsKnown}
                  platform={platform}
                />
              ) : (
                // The plan reaches the change's own server through the change's context.
                <SourceContext.Provider value={source}>
                  <PlanPage
                    changeId={change.id}
                    source={source}
                    generation={generation}
                    readOnly={readOnly}
                  />
                </SourceContext.Provider>
              )}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
