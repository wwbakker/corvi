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
import { useServerEvent, type ServerEvent } from "../app-root/events.ts";
import { sourceOf, useWorkspaceClient, useWorkspaceSource } from "../app-root/sources/sources.ts";
import { terminalPage } from "../app-root/terminalPage.ts";
import { useTerminalSlot } from "../app-root/terminalSlotContext.ts";
import { OrchestratorSettings } from "./OrchestratorSettings.tsx";

/** The server events after which the tab reads the orchestrator again: its entries and settings
 * (`feedback`), the changes it started (`changes`), and the windows their agents work in, which
 * carry each agent's working state (`windows`). */
const NEWS: ReadonlySet<string> = new Set<ServerEvent>(["feedback", "changes", "windows"]);

/** A slow re-read while the tab shows, for what changes with no event: a started change's grace
 * running out, an agent whose reporter stopped heartbeating, and the orchestrator's own harness
 * exiting in its pane. */
const FALLBACK_MS = 10_000;

/** How long from `now` until the first cooling change's slot frees, or undefined when none frees
 * later than `now`. An end already past is the server's to have seen: the read that showed it was
 * older than its clock, and the next news or the fallback brings the newer one. */
const untilCooled = (status: OrchestratorStatusDto | null, now: number): number | undefined => {
  let earliest: number | undefined;
  for (const change of status?.changes ?? []) {
    if (change.coolingUntil === undefined) continue;
    const at = Date.parse(change.coolingUntil);
    if (Number.isFinite(at) && at > now && (earliest === undefined || at < earliest)) earliest = at;
  }
  return earliest === undefined ? undefined : earliest - now;
};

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

  // One read at a time: news that comes during a read (a reconnect says every event at once)
  // asks for one more read after it, not one each.
  const reading = useRef<{ again: boolean } | null>(null);

  const readOnce = useCallback(async (): Promise<void> => {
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

  const refresh = useCallback(async (): Promise<void> => {
    if (reading.current !== null) {
      reading.current.again = true;
      return;
    }
    const current = { again: true };
    reading.current = current;
    try {
      while (current.again) {
        current.again = false;
        await readOnce();
      }
    } finally {
      reading.current = null;
    }
  }, [readOnce]);

  useEffect(() => {
    if (!visible) return;
    void refresh();
    const timer = setInterval(() => void refresh(), FALLBACK_MS);
    return () => clearInterval(timer);
  }, [visible, refresh]);

  // Read again when the server says something the status is made of changed: the workspace's own
  // events for a local workspace, its relayed ones for a remote one.
  const onLocalNews = useCallback(() => {
    if (visible && source === "") void refresh();
  }, [visible, source, refresh]);
  useServerEvent("feedback", onLocalNews);
  useServerEvent("changes", onLocalNews);
  useServerEvent("windows", onLocalNews);
  useServerEvent(
    "source",
    useCallback(
      (raw: string) => {
        if (!visible || source === "") return;
        // A reconnect says every event with no payload: what was missed is this source's too.
        if (raw === "") {
          void refresh();
          return;
        }
        try {
          const envelope = JSON.parse(raw) as { source?: string; event?: string };
          if (envelope.source === source && envelope.event !== undefined && NEWS.has(envelope.event))
            void refresh();
        } catch {
          // A malformed envelope says nothing about this workspace.
        }
      },
      [visible, source, refresh],
    ),
  );

  // A cooling change frees its slot by the clock, with no event: read again when the first does.
  useEffect(() => {
    if (!visible) return;
    const wait = untilCooled(status, Date.now());
    if (wait === undefined) return;
    // A moment past the edge, so the read lands after the server's own clock has passed it.
    const timer = setTimeout(() => void refresh(), wait + 250);
    return () => clearTimeout(timer);
  }, [visible, status, refresh]);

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
