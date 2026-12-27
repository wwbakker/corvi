/** Named network operations for browser consumers, by domain.
 *
 * One entrypoint, one transport, domain namespaces: `client.changes.complete(input)` and
 * friends. Request and response types come from the canonical contracts schema, so the server
 * and the client cannot disagree silently, and a failure is a classified `ClientError` rather
 * than a bare `Error`.
 */
import { makeBrowserApi, type BrowserApi } from "./browser.ts";
import { makeChangesApi, type ChangesApi } from "./changes.ts";
import { makeDashboardApi, type DashboardApi } from "./dashboard.ts";
import { makeDeskApi, type DeskApi } from "./desk.ts";
import { makeDevicesApi, type DevicesApi } from "./devices.ts";
import { makeEventLogApi, type EventLogApi } from "./eventLog.ts";
import { makeFeedbackApi, type FeedbackApi } from "./feedback.ts";
import { makeHarnessProfilesApi, type HarnessProfilesApi } from "./harnessProfiles.ts";
import { makeOrchestratorApi, type OrchestratorApi } from "./orchestrator.ts";
import { makeProjectsApi, type ProjectsApi } from "./projects.ts";
import { makeSchedulesApi, type SchedulesApi } from "./schedules.ts";
import { makePowerApi, type PowerApi } from "./power.ts";
import { makeQuestionsApi, type QuestionsApi } from "./questions.ts";
import { makeRemotesApi, type RemotesApi } from "./remotes.ts";
import { makeFilesApi, type FilesApi } from "./fileApi.ts";
import { makeConfigFilesApi, type ConfigFilesApi } from "./configApi.ts";
import { makeRepositoriesApi, type RepositoriesApi } from "./repositories.ts";
import { makeServerApi, type ServerApi } from "./server.ts";
import { makePromptsApi, makeScriptsApi, type PromptsApi, type ScriptsApi } from "./scriptsAndPrompts.ts";
import { makeSettingsApi, type SettingsApi } from "./settings.ts";
import { makeSubagentsApi, type SubagentsApi } from "./subagents.ts";
import { makeTailscaleApi, type TailscaleApi } from "./tailscale.ts";
import { makeTerminalsApi, type TerminalsApi } from "./terminals.ts";
import { makePhonesApi, type PhonesApi } from "./phones.ts";
import { makeUpdateApi, type UpdateApi } from "./update.ts";
import { makeWizardApi, type WizardApi } from "./wizard.ts";
import { makeWorkflowApi, type WorkflowApi } from "./workflow.ts";
import { makeWorkspacesApi, type WorkspacesApi } from "./workspaces.ts";
import { transport, type ClientOptions } from "./transport.ts";

export interface CorviClient {
  readonly browser: BrowserApi;
  readonly changes: ChangesApi;
  readonly dashboard: DashboardApi;
  readonly desk: DeskApi;
  readonly devices: DevicesApi;
  readonly eventLog: EventLogApi;
  readonly feedback: FeedbackApi;
  readonly files: FilesApi;
  /** The configuration API: indexes, references, moves that rewrite them, writes by reference. */
  readonly config: ConfigFilesApi;
  readonly orchestrator: OrchestratorApi;
  readonly projects: ProjectsApi;
  readonly schedules: SchedulesApi;
  readonly power: PowerApi;
  readonly questions: QuestionsApi;
  readonly remotes: RemotesApi;
  readonly terminals: TerminalsApi;
  readonly repositories: RepositoriesApi;
  readonly wizard: WizardApi;
  readonly workspaces: WorkspacesApi;
  readonly settings: SettingsApi;
  readonly scripts: ScriptsApi;
  readonly prompts: PromptsApi;
  readonly subagents: SubagentsApi;
  readonly workflow: WorkflowApi;
  readonly harnessProfiles: HarnessProfilesApi;
  readonly tailscale: TailscaleApi;
  readonly update: UpdateApi;
  readonly phones: PhonesApi;
  readonly server: ServerApi;
}

export const makeCorviClient = (options: ClientOptions): CorviClient => {
  const { send } = transport(options);
  return {
    browser: makeBrowserApi(send),
    changes: makeChangesApi(send),
    dashboard: makeDashboardApi(send),
    desk: makeDeskApi(send),
    devices: makeDevicesApi(send),
    eventLog: makeEventLogApi(send),
    feedback: makeFeedbackApi(send),
    files: makeFilesApi(send),
    config: makeConfigFilesApi(send),
    orchestrator: makeOrchestratorApi(send),
    projects: makeProjectsApi(send),
    schedules: makeSchedulesApi(send),
    power: makePowerApi(send),
    questions: makeQuestionsApi(send),
    remotes: makeRemotesApi(send),
    terminals: makeTerminalsApi(send),
    repositories: makeRepositoriesApi(send),
    wizard: makeWizardApi(send),
    workspaces: makeWorkspacesApi(send),
    settings: makeSettingsApi(send),
    scripts: makeScriptsApi(send),
    prompts: makePromptsApi(send),
    subagents: makeSubagentsApi(send),
    workflow: makeWorkflowApi(send),
    harnessProfiles: makeHarnessProfilesApi(send),
    tailscale: makeTailscaleApi(send),
    update: makeUpdateApi(send),
    phones: makePhonesApi(send),
    server: makeServerApi(send),
  };
};

export { ClientError, directoryListingQuery, makeWireClient } from "./transport.ts";
export type { ClientOptions, FetchLike, RequestOptions, WireClient } from "./transport.ts";
export type { DirectoryListingSpec, WidgetItemDto } from "@corvi/contracts/api";
export type { EventLogFilter } from "./eventLog.ts";
export type { FeedbackTarget } from "./feedback.ts";
export type { OrchestratorOf } from "./orchestrator.ts";
export type { ProjectTarget } from "./projects.ts";
export type { SchedulesOf } from "./schedules.ts";
export type { TerminalsOf } from "./transport.ts";
export type { FileApi, FilesApi } from "./fileApi.ts";
export type { ConfigApi, ConfigFilesApi } from "./configApi.ts";
