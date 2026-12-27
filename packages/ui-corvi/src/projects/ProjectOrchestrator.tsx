/**
 * A project's Orchestrator view: the pickup of its feedback. The project's standing agent turns the entries
 * marked for automated pickup into changes of the project, a few at a time. The view asks it to, says how
 * many changes are working (and open) against how many may be, and lists them. The agent itself is one of
 * the project's terminals, where it is stopped too. The caps are the workspace's, on the Feedback page.
 */
import { type JSX, useCallback, useEffect, useRef, useState } from "react";
import type { OrchestratorPaneDto, OrchestratorStatusDto } from "@corvi/contracts/orchestrator";
import type { OrchestratorOf } from "@corvi/client";
import { useLeaderGroup, type LeaderTarget } from "../app-root/keyboard/leader.tsx";
import { useChangeClient } from "../app-root/sources/sources.ts";

/** How often the view reads the orchestrator again: the changes' states move with their agents, and
 * no server event says so. */
const REFRESH_MS = 3_000;

export type ProjectOrchestratorProps = {
  /** The workspace id on the server that hosts it. */
  readonly workspace: string;
  readonly project: string;
  /** Nothing starts in an archived project. */
  readonly archived: boolean;
  /** Its server cannot be reached: nothing is read or done. */
  readonly blocked: boolean;
  /** Show one of the project's terminals. */
  readonly onOpenWindow: (window: string) => void;
  readonly onOpenChange: (changeId: string) => void;
};

/** What the caps are worked out from: a project's status has them, and the workspace's overview. */
export type Slots = Pick<OrchestratorStatusDto, "active" | "maxActive" | "open"> & {
  readonly maxOpen?: number | undefined;
};

/** "1 of 3 working · 2 queued", with "· 4 of 5 open" when the open changes are capped. */
export const slotsSummary = (slots: Slots, queued: number): string =>
  [
    `${slots.active} of ${slots.maxActive} working`,
    ...(slots.maxOpen === undefined ? [] : [`${slots.open} of ${slots.maxOpen} open`]),
    `${queued} queued`,
  ].join(" · ");

/** "until 14:05:30": when a cooling change's slot frees. */
const coolingTitle = (coolingUntil: string): string =>
  `Its agent stopped; it keeps its slot until ${new Date(coolingUntil).toLocaleTimeString()}`;

export function ProjectOrchestrator({
  workspace,
  project,
  archived,
  blocked,
  onOpenWindow,
  onOpenChange,
}: ProjectOrchestratorProps): JSX.Element {
  const client = useChangeClient();

  const [pane, setPane] = useState<OrchestratorPaneDto | null>(null);
  const [status, setStatus] = useState<OrchestratorStatusDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Bumped by every Start: a read that began before one must not put the pane it saw back over the
  // answer the click got.
  const paneGeneration = useRef(0);

  const refresh = useCallback(async (): Promise<void> => {
    const generation = paneGeneration.current;
    const of: OrchestratorOf = { workspace, project };
    try {
      const [nextPane, nextStatus] = await Promise.all([
        client.orchestrator.pane(of),
        client.orchestrator.status(of),
      ]);
      if (generation === paneGeneration.current) setPane(nextPane);
      setStatus(nextStatus);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [client, workspace, project]);

  useEffect(() => {
    if (blocked) return;
    void refresh();
    const timer = setInterval(() => void refresh(), REFRESH_MS);
    return () => clearInterval(timer);
  }, [blocked, refresh]);

  const start = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    paneGeneration.current += 1;
    try {
      const next = await client.orchestrator.startPane({ workspace, project });
      paneGeneration.current += 1;
      setPane(next);
      if (next.window !== undefined) onOpenWindow(next.window);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const panel = useRef<HTMLElement>(null);
  const controls = (selector: string): readonly LeaderTarget[] =>
    [...(panel.current?.querySelectorAll<HTMLElement>(selector) ?? [])].map((element) => ({ element }));
  // The letters the page's own row leaves free: Start, the agent's terminal, and the changes.
  useLeaderGroup("project-orchestrator", "hjk", () => [
    { kind: "target", element: controls("[data-orchestrator-run]")[0]?.element ?? null },
    { kind: "target", element: controls("[data-orchestrator-window]")[0]?.element ?? null },
    { kind: "selector", align: "start", items: () => controls("button.feedback-orchestrated-row") },
  ]);

  const running = pane?.running === true;
  const window = pane?.window;

  return (
    <section ref={panel} className="project-orchestrator" aria-label="Feedback orchestrator">
      <div className="feedback-orchestrator-head">
        <span className="summary" data-orchestrator-slots>
          {status === null ? "loading…" : slotsSummary(status, status.queue.length)}
        </span>
        {running && pane.agentStatus !== undefined && (
          <span className={`tag feedback-orchestrated-${pane.agentStatus}`}>{pane.agentStatus}</span>
        )}
        <span className="spacer" />
        {window !== undefined && (
          <button type="button" data-orchestrator-window onClick={() => onOpenWindow(window)}>
            Open terminal
          </button>
        )}
        <button
          type="button"
          data-orchestrator-run
          className={running ? undefined : "primary"}
          disabled={busy || pane === null || archived || blocked}
          title={
            running
              ? "Type into the project's agent that it must pick up the queue, and send that"
              : undefined
          }
          onClick={() => void start()}
        >
          {busy ? "Starting…" : running ? "Pick up again" : "Start"}
        </button>
      </div>

      {error && <div className="error-banner">{error}</div>}

      {status !== null && status.changes.length > 0 && (
        <div className="feedback-orchestrated" aria-label="Changes the orchestrator started">
          {status.changes.map((change) => (
            <button
              key={change.changeId}
              type="button"
              className="feedback-orchestrated-row"
              onClick={() => onOpenChange(change.changeId)}
            >
              <span
                className={`tag feedback-orchestrated-${change.state}`}
                {...(change.coolingUntil === undefined ? {} : { title: coolingTitle(change.coolingUntil) })}
              >
                {change.coolingUntil === undefined ? change.state : "cooling down"}
              </span>
              <span className="feedback-row-desc">{change.title}</span>
              <span className="feedback-time">{change.changeId}</span>
            </button>
          ))}
        </div>
      )}

      {status !== null && status.others.length > 0 && (
        <div className="feedback-orchestrated" aria-label="Your changes that hold a working slot">
          {status.others.map((change) => (
            <button
              key={change.changeId}
              type="button"
              className="feedback-orchestrated-row"
              title="You started this change's agent: while it works, it takes one of the orchestrator's slots"
              onClick={() => onOpenChange(change.changeId)}
            >
              <span
                className="tag feedback-orchestrated-working"
                {...(change.coolingUntil === undefined ? {} : { title: coolingTitle(change.coolingUntil) })}
              >
                {change.coolingUntil === undefined ? "working" : "cooling down"}
              </span>
              <span className="tag">yours</span>
              <span className="feedback-row-desc">{change.title}</span>
              <span className="feedback-time">{change.changeId}</span>
            </button>
          ))}
        </div>
      )}

      {pane !== null && (
        <p className="hint feedback-empty">
          {archived
            ? "The project is archived: take it out of the archive to pick up its feedback."
            : running
              ? "The project's agent is one of its terminals: close that to stop it. The changes it started go on."
              : `Mark feedback entries about this project's repositories for automated pickup, then press Start. The project's agent opens as a terminal and turns them into changes of this project, each on its workflow with an agent of its own. It keeps at most ${status?.maxActive ?? "a few"} working at a time in the workspace.`}
        </p>
      )}
    </section>
  );
}
