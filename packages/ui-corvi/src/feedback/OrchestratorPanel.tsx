/**
 * The Feedback page's Orchestrator tab: what the workspace's orchestrators share — the caps, and the
 * slots left under them — and one line per project with its own orchestrator's state, which leads to the
 * project where it is started, stopped and watched (`projects/ProjectOrchestrator.tsx`).
 */
import { type JSX, useCallback, useEffect, useRef, useState } from "react";
import type { OrchestratorOverviewDto } from "@corvi/contracts/orchestrator";
import { useLeaderGroup } from "../app-root/keyboard/leader.tsx";
import { useWorkspaceClient } from "../app-root/sources/sources.ts";
import { slotsSummary } from "../projects/ProjectOrchestrator.tsx";
import { OrchestratorSettings } from "./OrchestratorSettings.tsx";

/** How often the tab reads the orchestrators again while it shows: the changes' states move with
 * their agents, and no server event says so. */
const REFRESH_MS = 3_000;

export type OrchestratorPanelProps = {
  /** The workspace id on the server that hosts it. */
  readonly workspace?: string;
  /** Whether the tab is the one showing: it reads only then. */
  readonly visible: boolean;
  /** Open a project's Orchestrator view, by the project's workspace on its own server. */
  readonly onOpenProject: (workspace: string, project: string) => void;
};

/** "working", "waiting" or "running" for one that runs; "not running" for one that does not. */
const stateOf = ({ running, agentStatus }: OrchestratorOverviewDto["projects"][number]): string =>
  running ? (agentStatus ?? "running") : "not running";

export function OrchestratorPanel({
  workspace,
  visible,
  onOpenProject,
}: OrchestratorPanelProps): JSX.Element {
  const client = useWorkspaceClient();
  const [overview, setOverview] = useState<OrchestratorOverviewDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const refresh = useCallback(
    (): Promise<void> =>
      client.orchestrator.overview(workspace).then(
        (next) => {
          setOverview(next);
          setError(null);
        },
        (cause: Error) => setError(cause.message),
      ),
    [client, workspace],
  );
  useEffect(() => {
    if (!visible) return;
    void refresh();
    const timer = setInterval(() => void refresh(), REFRESH_MS);
    return () => clearInterval(timer);
  }, [visible, refresh]);

  const projectList = useRef<HTMLDivElement>(null);
  useLeaderGroup("feedback-orchestrators", "a", () => [
    visible
      ? {
          kind: "selector",
          align: "start",
          stay: true,
          items: () =>
            [...(projectList.current?.querySelectorAll<HTMLElement>("button") ?? [])].map((element) => ({
              element,
            })),
        }
      : null,
  ]);

  const queued = (overview?.projects ?? []).reduce((count, one) => count + one.queued, 0);
  const uncovered = overview?.uncovered.length ?? 0;
  return (
    <section className="widget feedback-orchestrator" aria-label="Feedback orchestrators">
      <div className="feedback-orchestrator-head">
        <span className="summary" data-orchestrator-slots>
          {overview === null ? "loading…" : slotsSummary(overview, queued)}
        </span>
      </div>
      <OrchestratorSettings
        client={client}
        {...(workspace === undefined ? {} : { workspace })}
        onChanged={() => void refresh()}
      />
      {error && <div className="error-banner">{error}</div>}
      <p className="hint">
        Each project has its own orchestrator, for the entries about its repositories. They share the caps
        above.
      </p>
      {overview !== null && overview.projects.length === 0 && (
        <p className="hint feedback-empty">
          This workspace has no projects yet: make one on the Projects page, with the repositories whose
          feedback an orchestrator should pick up.
        </p>
      )}
      <div
        className="feedback-orchestrated"
        aria-label="The projects and their orchestrators"
        ref={projectList}
      >
        {(overview?.projects ?? []).map((one) => (
          <button
            key={one.project}
            type="button"
            className="feedback-orchestrated-row"
            onClick={() => overview !== null && onOpenProject(overview.workspace, one.project)}
          >
            <span className={`tag${one.running ? ` feedback-orchestrated-${stateOf(one)}` : ""}`}>
              {stateOf(one)}
            </span>
            <span className="feedback-row-desc">{one.title}</span>
            <span className="feedback-time">
              {one.queued} queued · {one.open} open
            </span>
          </button>
        ))}
      </div>
      {uncovered > 0 && (
        <p className="hint" data-orchestrator-uncovered>
          {uncovered === 1 ? "1 marked entry is" : `${uncovered} marked entries are`} about repositories no
          project has together, so nobody picks {uncovered === 1 ? "it" : "them"} up. The Entries tab marks{" "}
          {uncovered === 1 ? "it" : "them"}.
        </p>
      )}
    </section>
  );
}
