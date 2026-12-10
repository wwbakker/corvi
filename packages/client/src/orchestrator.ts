/** The feedback orchestrator: its status, starting a queued entry, the wait, and its own pane.
 *
 * Every operation names the workspace it acts on by id; the server that hosts the workspace
 * answers (the local server, or a remote workspace's through its gateway prefix). */
import {
  OrchestratorAwaitResultSchema,
  OrchestratorPaneSchema,
  OrchestratorSettingsSchema,
  OrchestratorStartResultSchema,
  OrchestratorStatusSchema,
  type OrchestratorAwaitResultDto,
  type OrchestratorPaneDto,
  type OrchestratorSettingsDto,
  type OrchestratorSettingsPatchDto,
  type OrchestratorStartResultDto,
  type OrchestratorStatusDto,
} from "@corvi/contracts/orchestrator";

import { TerminalScreenSchema, type TerminalScreenDto } from "@corvi/contracts/api";

import { request, type RequestOptions, type Send } from "./transport.ts";

const query = (workspace: string | undefined, extra?: Record<string, string | undefined>): string => {
  const params = new URLSearchParams();
  if (workspace) params.set("workspace", workspace);
  for (const [key, value] of Object.entries(extra ?? {})) {
    if (value) params.set(key, value);
  }
  const encoded = params.toString();
  return encoded ? `?${encoded}` : "";
};

export interface OrchestratorApi {
  /** The queue, the changes the orchestrator started, and the free slots. */
  readonly status: (workspace?: string, options?: RequestOptions) => Promise<OrchestratorStatusDto>;
  /** Turn one queued entry into a change and start its agent. Refused when no slot is free. */
  readonly start: (
    entry: string,
    workspace?: string,
    options?: RequestOptions,
  ) => Promise<OrchestratorStartResultDto>;
  /** Park until the status differs from the one `since` names (or from the one at the call), or
   * the horizon passes. Live, not replayable: an interrupted wait is simply asked again. */
  readonly await: (
    since?: string,
    workspace?: string,
    options?: RequestOptions,
  ) => Promise<OrchestratorAwaitResultDto>;
  /** The orchestrator's own pane: whether it runs, and where its terminal attaches. */
  readonly pane: (workspace?: string, options?: RequestOptions) => Promise<OrchestratorPaneDto>;
  /** What the orchestrator's pane shows, as text; `lines` is how many rows above the screen to
   * include (default 0). */
  readonly screen: (
    lines?: number,
    workspace?: string,
    options?: RequestOptions,
  ) => Promise<TerminalScreenDto>;
  /** Start the orchestrator's harness; one already running is answered as it is. */
  readonly startPane: (workspace?: string, options?: RequestOptions) => Promise<OrchestratorPaneDto>;
  /** Stop the orchestrator's harness. The changes it started keep running. */
  readonly stopPane: (workspace?: string, options?: RequestOptions) => Promise<OrchestratorPaneDto>;
  /** Type the orchestrator's prompt into its running pane and submit it. */
  readonly submitPrompt: (workspace?: string, options?: RequestOptions) => Promise<OrchestratorPaneDto>;
  /** The caps, the cooldown and the harness profile: the workspace's own, and in effect. */
  readonly settings: (workspace?: string, options?: RequestOptions) => Promise<OrchestratorSettingsDto>;
  /** Change the workspace's own orchestrator settings; `null` makes one inherit again. */
  readonly writeSettings: (
    patch: OrchestratorSettingsPatchDto,
    workspace?: string,
    options?: RequestOptions,
  ) => Promise<OrchestratorSettingsDto>;
}

export const makeOrchestratorApi = (send: Send): OrchestratorApi => ({
  status: (workspace, options) =>
    request(send, "GET", `/orchestrator/status${query(workspace)}`, OrchestratorStatusSchema, options),
  start: (entry, workspace, options) =>
    request(send, "POST", `/orchestrator/start${query(workspace)}`, OrchestratorStartResultSchema, {
      ...options,
      body: { entry },
    }),
  await: (since, workspace, options) =>
    request(
      send,
      "GET",
      `/orchestrator/await${query(workspace, { since })}`,
      OrchestratorAwaitResultSchema,
      options,
    ),
  pane: (workspace, options) =>
    request(send, "GET", `/orchestrator/pane${query(workspace)}`, OrchestratorPaneSchema, options),
  screen: (lines, workspace, options) =>
    request(
      send,
      "GET",
      `/orchestrator/pane/screen${query(workspace, { lines: lines === undefined ? undefined : String(lines) })}`,
      TerminalScreenSchema,
      options,
    ),
  startPane: (workspace, options) =>
    request(send, "POST", `/orchestrator/pane${query(workspace)}`, OrchestratorPaneSchema, options),
  stopPane: (workspace, options) =>
    request(send, "DELETE", `/orchestrator/pane${query(workspace)}`, OrchestratorPaneSchema, options),
  submitPrompt: (workspace, options) =>
    request(send, "POST", `/orchestrator/pane/prompt${query(workspace)}`, OrchestratorPaneSchema, options),
  settings: (workspace, options) =>
    request(send, "GET", `/orchestrator/settings${query(workspace)}`, OrchestratorSettingsSchema, options),
  writeSettings: (patch, workspace, options) =>
    request(send, "PATCH", `/orchestrator/settings${query(workspace)}`, OrchestratorSettingsSchema, {
      ...options,
      body: patch,
    }),
});
