/** The feedback orchestrator: its status, starting a queued entry, the wait, and its own pane.
 *
 * Every operation names the project whose orchestrator it is about, and its workspace, by id; the server
 * that hosts the workspace answers (the local server, or a remote workspace's through its gateway prefix). */
import {
  OrchestratorAwaitResultSchema,
  OrchestratorOverviewSchema,
  OrchestratorPaneSchema,
  OrchestratorSettingsSchema,
  OrchestratorStartResultSchema,
  OrchestratorStatusSchema,
  type OrchestratorAwaitResultDto,
  type OrchestratorOverviewDto,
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

/** Whose orchestrator: a project's, in the workspace given or else the server's default one. */
export type OrchestratorOf = { readonly project: string; readonly workspace?: string };

const queryOf = (of: OrchestratorOf, extra?: Record<string, string | undefined>): string =>
  query(of.workspace, { project: of.project, ...extra });

export interface OrchestratorApi {
  /** The workspace's orchestrators beside each other, and the slots they share. */
  readonly overview: (workspace?: string, options?: RequestOptions) => Promise<OrchestratorOverviewDto>;
  /** The queue, the changes the orchestrator started, and the free slots. */
  readonly status: (of: OrchestratorOf, options?: RequestOptions) => Promise<OrchestratorStatusDto>;
  /** Turn one queued entry into a change of the project and start its agent. Refused when no slot is
   * free. */
  readonly start: (
    entry: string,
    of: OrchestratorOf,
    options?: RequestOptions,
  ) => Promise<OrchestratorStartResultDto>;
  /** Park until the status differs from the one `since` names (or from the one at the call), or
   * the horizon passes. Live, not replayable: an interrupted wait is simply asked again. */
  readonly await: (
    since: string | undefined,
    of: OrchestratorOf,
    options?: RequestOptions,
  ) => Promise<OrchestratorAwaitResultDto>;
  /** The orchestrator's own pane: whether it runs, and where its terminal attaches. */
  readonly pane: (of: OrchestratorOf, options?: RequestOptions) => Promise<OrchestratorPaneDto>;
  /** What the orchestrator's pane shows, as text; `lines` is how many rows above the screen to
   * include (default 0). */
  readonly screen: (
    lines: number | undefined,
    of: OrchestratorOf,
    options?: RequestOptions,
  ) => Promise<TerminalScreenDto>;
  /** Start the orchestrator's harness; one already running is answered as it is. */
  readonly startPane: (of: OrchestratorOf, options?: RequestOptions) => Promise<OrchestratorPaneDto>;
  /** Stop the orchestrator's harness. The changes it started keep running. */
  readonly stopPane: (of: OrchestratorOf, options?: RequestOptions) => Promise<OrchestratorPaneDto>;
  /** Type the orchestrator's prompt into its running pane and submit it. */
  readonly submitPrompt: (of: OrchestratorOf, options?: RequestOptions) => Promise<OrchestratorPaneDto>;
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
  overview: (workspace, options) =>
    request(send, "GET", `/orchestrator/overview${query(workspace)}`, OrchestratorOverviewSchema, options),
  status: (of, options) =>
    request(send, "GET", `/orchestrator/status${queryOf(of)}`, OrchestratorStatusSchema, options),
  start: (entry, of, options) =>
    request(send, "POST", `/orchestrator/start${queryOf(of)}`, OrchestratorStartResultSchema, {
      ...options,
      body: { entry },
    }),
  await: (since, of, options) =>
    request(
      send,
      "GET",
      `/orchestrator/await${queryOf(of, { since })}`,
      OrchestratorAwaitResultSchema,
      options,
    ),
  pane: (of, options) =>
    request(send, "GET", `/orchestrator/pane${queryOf(of)}`, OrchestratorPaneSchema, options),
  screen: (lines, of, options) =>
    request(
      send,
      "GET",
      `/orchestrator/pane/screen${queryOf(of, { lines: lines === undefined ? undefined : String(lines) })}`,
      TerminalScreenSchema,
      options,
    ),
  startPane: (of, options) =>
    request(send, "POST", `/orchestrator/pane${queryOf(of)}`, OrchestratorPaneSchema, options),
  stopPane: (of, options) =>
    request(send, "DELETE", `/orchestrator/pane${queryOf(of)}`, OrchestratorPaneSchema, options),
  submitPrompt: (of, options) =>
    request(send, "POST", `/orchestrator/pane/prompt${queryOf(of)}`, OrchestratorPaneSchema, options),
  settings: (workspace, options) =>
    request(send, "GET", `/orchestrator/settings${query(workspace)}`, OrchestratorSettingsSchema, options),
  writeSettings: (patch, workspace, options) =>
    request(send, "PATCH", `/orchestrator/settings${query(workspace)}`, OrchestratorSettingsSchema, {
      ...options,
      body: patch,
    }),
});
