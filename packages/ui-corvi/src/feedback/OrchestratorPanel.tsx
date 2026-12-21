/**
 * The Feedback page's Orchestrator tab: the workspace's feedback orchestrator — an agent in a
 * pane of its own that turns the entries marked for automated pickup into changes, a few at a
 * time. The tab starts and stops it, sends it its prompt when the user is ready, shows its
 * terminal and its settings, and says how many of the changes it started are working (and open)
 * against how many may be.
 *
 * The pane belongs to the workspace, not to a change: its terminal is the slot's pane with the
 * orchestrator as its owner.
 */
import { type JSX, useCallback, useEffect, useRef, useState } from "react";
import type { OrchestratorPaneDto, OrchestratorStatusDto } from "@corvi/contracts/orchestrator";
import type { Platform } from "@corvi/terminals/model";
import { sourceOf, useWorkspaceClient, useWorkspaceSource } from "../app-root/sources/sources.ts";
import { terminalPage } from "../app-root/terminalPage.ts";
import { useTerminalSlot } from "../app-root/terminalSlotContext.ts";
import { OrchestratorSettings } from "./OrchestratorSettings.tsx";

/** How often the tab reads the orchestrator again while it shows: the changes' states move with
 * their agents, and no server event says so. */
const REFRESH_MS = 3_000;

export type OrchestratorPanelProps = {
  /** The workspace id on the server that hosts it. */
  readonly workspace?: string;
  /** Whether the tab is the one showing: it reads, and its terminal connects, only then. */
  readonly visible: boolean;
  readonly platform: Platform;
  readonly onOpenChange: (changeId: string) => void;
};

/** "1 of 3 working · 2 queued", with "· 4 of 5 open" when the open changes are capped. */
export const slotsSummary = (status: OrchestratorStatusDto): string =>
  [
    `${status.active} of ${status.maxActive} working`,
    ...(status.maxOpen === undefined ? [] : [`${status.open} of ${status.maxOpen} open`]),
    `${status.queue.length} queued`,
  ].join(" · ");

/** "until 14:05:30": when a cooling change's slot frees. */
const coolingTitle = (coolingUntil: string): string =>
  `Its agent stopped; it keeps its slot until ${new Date(coolingUntil).toLocaleTimeString()}`;

export function OrchestratorPanel({
  workspace,
  visible,
  platform,
  onOpenChange,
}: OrchestratorPanelProps): JSX.Element {
  const client = useWorkspaceClient();
  const source = useWorkspaceSource();
  const { Pane: TerminalPane } = useTerminalSlot();

  const [pane, setPane] = useState<OrchestratorPaneDto | null>(null);
  const [status, setStatus] = useState<OrchestratorStatusDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"start" | "stop" | "prompt" | null>(null);
  const [prompted, setPrompted] = useState(false);

  // Bumped by every Start and Stop: a read that began before one must not put the pane it saw
  // back over the answer the click got.
  const paneGeneration = useRef(0);

  const refresh = useCallback(async (): Promise<void> => {
    const generation = paneGeneration.current;
    try {
      const [nextPane, nextStatus] = await Promise.all([
        client.orchestrator.pane(workspace),
        client.orchestrator.status(workspace),
      ]);
      if (generation === paneGeneration.current) setPane(nextPane);
      setStatus(nextStatus);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [client, workspace]);

  useEffect(() => {
    if (!visible) return;
    void refresh();
    const timer = setInterval(() => void refresh(), REFRESH_MS);
    return () => clearInterval(timer);
  }, [visible, refresh]);

  const run = async (
    what: "start" | "stop" | "prompt",
    act: (workspace: string | undefined) => Promise<OrchestratorPaneDto>,
  ): Promise<void> => {
    setBusy(what);
    setError(null);
    paneGeneration.current += 1;
    try {
      const next = await act(workspace);
      paneGeneration.current += 1;
      setPane(next);
      // A fresh start has not been sent its prompt; a sent one says so until the next start.
      setPrompted(what === "prompt");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const running = pane?.running === true;
  const socket = running ? pane.socket : undefined;

  return (
    <section className="widget feedback-orchestrator" aria-label="Feedback orchestrator">
      <div className="feedback-orchestrator-head">
        <span className="summary" data-orchestrator-slots>
          {status === null ? "loading…" : slotsSummary(status)}
        </span>
        {running && pane.agentStatus !== undefined && (
          <span className={`tag feedback-orchestrated-${pane.agentStatus}`}>{pane.agentStatus}</span>
        )}
        <span className="spacer" />
        {running && (
          <button
            type="button"
            className={prompted ? undefined : "primary"}
            disabled={busy !== null}
            title="Type the orchestrator's instructions into its pane and send them. Press it once its harness is ready."
            onClick={() => void run("prompt", (ws) => client.orchestrator.submitPrompt(ws))}
          >
            {busy === "prompt" ? "Sending…" : prompted ? "Submit prompt again" : "Submit prompt"}
          </button>
        )}
        {running ? (
          <button
            type="button"
            disabled={busy !== null}
            onClick={() => void run("stop", (ws) => client.orchestrator.stopPane(ws))}
          >
            {busy === "stop" ? "Stopping…" : "Stop"}
          </button>
        ) : (
          <button
            type="button"
            className="primary"
            disabled={busy !== null || pane === null}
            onClick={() => void run("start", (ws) => client.orchestrator.startPane(ws))}
          >
            {busy === "start" ? "Starting…" : "Start"}
          </button>
        )}
      </div>

      <OrchestratorSettings
        client={client}
        {...(workspace === undefined ? {} : { workspace })}
        running={running}
        onChanged={() => void refresh()}
      />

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

      {running && socket !== undefined ? (
        <div className="terminal-host feedback-orchestrator-terminal">
          <TerminalPane
            owner={{ role: "orchestrator", workspace: pane.workspace }}
            // The server answers a path on its own origin; a remote workspace's is reached through
            // its gateway prefix, so the socket stays same-origin.
            url={source === "" ? socket : `${sourceOf(source).baseUrl}${socket}`}
            sessionId={pane.sessionId ?? null}
            error={null}
            visible={visible}
            platform={platform}
            page={terminalPage}
          />
        </div>
      ) : (
        pane !== null && (
          <p className="hint feedback-empty">
            The orchestrator is not running. Mark entries for automated pickup on the Entries tab, then start
            it and press Submit prompt once its harness is ready: it turns them into changes, each on its
            workflow with an agent of its own, and keeps at most {status?.maxActive ?? "a few"} working at a
            time.
          </p>
        )
      )}
    </section>
  );
}
