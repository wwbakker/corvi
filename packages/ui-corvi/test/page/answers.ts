/**
 * The fake API's default answers: one workspace, one change in it with one terminal window, an
 * empty power state, settings as a fresh install has them, and a host that is not running. Each is
 * typed by its wire contract (`@corvi/contracts`), so a contract change that the fake no longer
 * matches fails the typecheck rather than a page test that silently reads an old shape. The values
 * are what a real server answers on a fresh root, with its paths made neutral.
 *
 * A test answers differently for itself through the harness's overrides; these are what every page
 * reads to draw the shell, the home page and the change.
 */
import {
  WorkerId,
  type BuiltImagesDto,
  type ContainerProfileChoiceDto,
  type RunnerChoicesDto,
} from "@corvi/contracts/runners";
import type { MachinesResponseDto, MachineStatusDto } from "@corvi/contracts/machines";
import type { PoolStatusDto } from "@corvi/contracts/pools";
import type { EventLogPageDto } from "@corvi/contracts/event-log";
import type { HarnessSessionDto } from "@corvi/contracts/transcripts";
import type { PromptSummaryDto, ScriptSummaryDto } from "@corvi/contracts/scripts-and-prompts";
import type {
  AppUpdateStatusDto,
  CardInfoDto,
  ChangeSummaryDto,
  ChangeTabsResponseDto,
  ChangeWidgetsResponseDto,
  ChangeWireDto,
  CompletionDto,
  DirectoryListingDto,
  RecentRepositoriesDto,
  PlanDocDto,
  RepoStateDto,
  HostStatusDto,
  PagesResponseDto,
  TerminalsResponseDto,
  TerminalWindowDto,
  UrlDto,
  WizardResponseDto,
  WorkspacesResponseDto,
} from "@corvi/contracts/api";
import type { ChangeWorkflowResponseDto, WorkflowPointersDto } from "@corvi/contracts/change-workflow";
import type { FeedbackListDto } from "@corvi/contracts/feedback";
import type {
  HarnessCatalogResponseDto,
  HarnessProfileChoicesResponseDto,
  HarnessProfileListResponseDto,
} from "@corvi/contracts/harness-profiles";
import type { SubagentListResponseDto } from "@corvi/contracts/subagents";
import type { QuestionsOverviewDto } from "@corvi/contracts/questions";
import type { ChangeBrowserTabsDto } from "@corvi/contracts/browser";
import type { RemoteAvailabilitySnapshotDto } from "@corvi/contracts/availability";
import type { DeviceSessionResponseDto } from "@corvi/contracts/devices";
import type { PowerStateDto } from "@corvi/contracts/power";
import type { TailscaleStatusDto } from "@corvi/contracts/tailscale";
import type { SettingsView } from "@corvi/contracts/settings-view";
import type { ActionsFolder, ConfigIndex } from "@corvi/contracts/config-files";
import type { TreeListing } from "@corvi/contracts/files";

/** The one change the fake knows, and the window its terminal shows. */
export const CHANGE = { id: "demo", title: "Demo change" } as const;
export const WINDOW = { id: "@1", pane: "%7", label: "shell" } as const;
export const TERMINAL_URL = `/api/changes/${CHANGE.id}/terminal/socket`;

export const change: ChangeWireDto = {
  id: CHANGE.id,
  branch: CHANGE.id,
  checkouts: [],
  title: CHANGE.title,
  titleEdited: true,
  state: "Implementation",
  createdAt: "2026-12-01T09:00:00.000Z",
  revision: 1,
  formatVersion: 2,
};

const window: TerminalWindowDto = {
  index: 0,
  id: WINDOW.id,
  label: WINDOW.label,
  detail: "~",
  attention: false,
  active: true,
  activity: false,
  panes: [WINDOW.pane],
  activePane: WINDOW.pane,
};

/** The built-in container profile, as a picker lists it. */
export const DEFAULT_CONTAINER_CHOICE: ContainerProfileChoiceDto = {
  reference: "default",
  key: "builtin:default",
  label: "Corvi's own (Node, git, the agent programs)",
  source: "builtin",
  names: ["default", "builtin:default"],
};

/** A pool with nothing in it and no limits, open to the one workspace. */
export const poolOf = (machine: string, name: string, more: Partial<PoolStatusDto> = {}): PoolStatusDto => ({
  name,
  reference: `${machine}/${name}`,
  workspaces: ["default"],
  active: 0,
  total: 0,
  sessions: [],
  queue: [],
  stuck: false,
  ...more,
});

/** The server's own machine, with no container runtime. */
export const LOCAL_MACHINE: MachineStatusDto = {
  id: WorkerId.make("local"),
  name: "desk",
  local: true,
  connected: true,
  backends: ["host"],
  harnesses: ["pi"],
  sessions: 1,
  protocol: 2,
  differences: [],
  pools: [poolOf("local", "desk")],
};

/** The windows the change's terminal answers with after a window action (choosing one). */
export const WINDOWS: readonly TerminalWindowDto[] = [window];

/** Settings as a fresh install reads them: nothing set but what Corvi records of its own, every
 * extension there is to enable with the settings it declares. */
export const settings: SettingsView = {
  path: "/home/me/.config/corvi/config.json",
  machineName: "desk",
  file: { migrations: ["2026-01-01-done"] },
  effective: {
    changesRoot: "/home/me/corvi/changes",
    archiveRoot: "/home/me/corvi/changes-archive",
    repositoriesDirectory: "/home/me",
    notificationSound: true,
    notifications: {},
    contextMenu: true,
    terminalLinkClick: "tab",
    pageLinkClick: "tab",
    planTemplate: "# ",
    defaultWorkflow: "",
    harnessProfileDefaults: {},
    orchestratorMaxActive: 3,
    orchestratorCooldownSeconds: 60,
    orchestratorHarnessProfile: "",
    workspaces: [
      {
        id: "default",
        name: "Default workspace",
      },
    ],
    devices: [],
    remoteAccess: {
      enabled: false,
      port: 4110,
    },
    disabledHarnesses: [],
    runner: {},
    runsOn: ["local"],
    machines: {},
    poolCooldownSeconds: 60,
    containerVariables: {},
    env: {},
    worktreeCopy: [".idea", ".bsp", ".bloop", ".scala-build", ".metals", ".vscode"],
  },
  remoteAccessStatus: {
    enabled: false,
    listening: false,
  },
  overridden: {},
  overriddenExtensions: {},
  toolingDefault: [".idea", ".bsp", ".bloop", ".scala-build", ".metals", ".vscode"],
  extensions: [
    {
      name: "agents",
      title: "Coding agents",
      settings: [],
    },
    {
      name: "git",
      title: "Local changes",
      settings: [],
    },
    {
      name: "github",
      title: "GitHub",
      settings: [],
    },
    {
      name: "jira",
      title: "Jira",
      settings: [
        {
          key: "server",
          label: "Server",
          placeholder: "https://example.atlassian.net",
          hint: "Which Jira: the site's own address.",
        },
        {
          key: "email",
          label: "Account email",
          placeholder: "you@example.com",
          hint: "The Atlassian account the token belongs to — the username half of basic auth.",
        },
        {
          key: "project",
          label: "Project",
          placeholder: "PROJ",
          hint: "The project key. Issues are created in it, and its board is found from it.",
        },
        {
          key: "board",
          label: "Board",
          placeholder: "found from the project",
          hint: "The board the issue table comes from, by id — only needed when Corvi cannot pick one, and the error then says why.",
        },
        {
          key: "token",
          label: "API token",
          placeholder: "ATATT…",
          secret: true,
          hint: "Stored in this config file and used instead of the environment's token. Leave the mask to keep it, clear the field to fall back to the variable below.",
        },
        {
          key: "tokenEnv",
          label: "Token variable",
          placeholder: "JIRA_API_TOKEN",
          hint: "Which environment variable holds this site's token, when none is stored here. Naming one here is how a second client keeps its own token.",
        },
        {
          key: "assignee",
          label: "Assign new issues to",
          placeholder: "whoever the token belongs to",
          env: "CORVI_JIRA_ASSIGNEE",
        },
        {
          key: "startTransition",
          label: "Transition on starting a change",
          placeholder: "In Progress",
          env: "CORVI_JIRA_START_TRANSITION",
        },
        {
          key: "doneTransition",
          label: "Transition on completing one",
          placeholder: "Done",
          env: "CORVI_JIRA_DONE_TRANSITION",
        },
      ],
    },
    {
      name: "github-issues",
      title: "GitHub issues",
      settings: [],
    },
    {
      name: "azure-devops",
      title: "Azure DevOps",
      settings: [
        {
          key: "organization",
          label: "Organisation",
          placeholder: "whatever az devops configure holds",
          env: "CORVI_AZURE_ORG",
        },
        {
          key: "project",
          label: "Project",
          placeholder: "whatever az devops configure holds",
          env: "CORVI_AZURE_PROJECT",
        },
        {
          key: "pipeline",
          label: "How a build pipeline is named, and its deploy twin",
          hint: "Two names in order: build-example-api deploys through deploy-example-api.",
          list: true,
        },
        {
          key: "versionParameter",
          label: "Version parameter",
          hint: "Learnt per pipeline when this name does not fit: a pipeline with one other parameter is telling you which it is.",
        },
        {
          key: "environmentParameter",
          label: "Environment parameter",
        },
        {
          key: "environments",
          label: "Environments",
          hint: "In the order they are deployed to, which is the order the page shows them and the order promotion follows.",
          list: true,
          env: "CORVI_AZURE_ENVIRONMENTS",
        },
      ],
    },
    {
      name: "leftovers",
      title: "Leftovers",
      settings: [],
    },
    {
      name: "review",
      title: "Files",
      settings: [],
    },
    {
      name: "notes",
      title: "Notes",
      settings: [],
    },
  ],
};

const workspaces: WorkspacesResponseDto = {
  workspaces: [{ id: "default", name: "Default workspace" }],
  platform: "linux",
};

const appUpdate: AppUpdateStatusDto = {
  eligible: false,
  reason: "not running as the installed app",
  behind: 0,
  commits: [],
  progress: null,
  restartPending: false,
};

/** What the page of change `id` reads besides the change itself, for a change in a workspace with
 * no extensions (no cards, tabs or widgets of theirs) whose plan is just its title. */
export const changePage = (id: string, title: string): Record<string, unknown> => ({
  [`/api/changes/${id}/summary`]: {
    facts: [{ id: "terminals", label: "terminals idle", state: "none" }],
    state: "none",
  } satisfies ChangeSummaryDto,
  [`/api/changes/${id}/cards`]: [] satisfies CardInfoDto[],
  [`/api/changes/${id}/tabs`]: { tabs: [] } satisfies ChangeTabsResponseDto,
  [`/api/changes/${id}/widgets`]: { widgets: [] } satisfies ChangeWidgetsResponseDto,
  [`/api/changes/${id}/completion`]: {
    ready: true,
    reasons: [],
    tagged: [],
    toMerge: [],
  } satisfies CompletionDto,
  [`/api/changes/${id}/scripts`]: [] satisfies ScriptSummaryDto[],
  [`/api/changes/${id}/prompts`]: [] satisfies PromptSummaryDto[],
  // No completion has run, and an idea-like change has no checkouts.
  [`/api/changes/${id}/completion/progress`]: null,
  [`/api/changes/${id}/checkouts`]: [],
  [`/api/changes/${id}/repos`]: [] satisfies RepoStateDto[],
  [`/api/changes/${id}/subagents`]: { instances: [] } satisfies SubagentListResponseDto,
  // No web page has been opened in the change.
  [`/api/changes/${id}/browser`]: { tabs: [] } satisfies ChangeBrowserTabsDto,
  [`/api/changes/${id}/workflow`]: {
    workflow: null,
    text: "",
    revision: "r0",
  } satisfies ChangeWorkflowResponseDto,
  [`/api/changes/${id}/harness-profiles`]: {
    harnessProfiles: [],
    skipped: [],
    selection: { userDefault: "builtin:pi", subagentDefault: "builtin:pi" },
  } satisfies HarnessProfileListResponseDto,
  // No agent has run in the change yet: the new-terminal dialog has no session to resume.
  [`/api/changes/${id}/harness-sessions`]: [] satisfies HarnessSessionDto[],
  [`/api/changes/${id}/plan`]: { text: `# ${title}\n`, revision: "r1" } satisfies PlanDocDto,
});

/** The GET answers by path. */
export const answers: Readonly<Record<string, unknown>> = {
  "/api/devices/session": { authenticated: true, local: true } satisfies DeviceSessionResponseDto,
  "/api/power": { phase: "disarmed", agents: [] } satisfies PowerStateDto,
  "/api/changes": [change],
  [`/api/changes/${CHANGE.id}`]: change,
  [`/api/changes/${CHANGE.id}/terminal`]: { url: TERMINAL_URL } satisfies UrlDto,
  ...changePage(CHANGE.id, CHANGE.title),
  "/api/workflow-pointers": {} satisfies WorkflowPointersDto,
  "/api/questions": { changes: [], open: 0 } satisfies QuestionsOverviewDto,
  // The new-change wizard: no extension steps, the one workflow a fresh install has, the builtin
  // harness profiles, and a home directory with nothing in it that is a repository.
  "/api/wizard": {
    steps: [],
    planTemplate: "# ",
    workflows: [{ key: "builtin:feature", id: "feature", label: "Feature" }],
    defaultWorkflow: "",
  } satisfies WizardResponseDto,
  "/api/harness-profiles": {
    harnessProfiles: [
      { key: "builtin:pi", id: "pi", source: "builtin", label: "Pi", harness: "pi" },
      { key: "builtin:pi-bare", id: "pi-bare", source: "builtin", label: "Bare Pi", harness: "pi" },
    ],
    skipped: [],
  } satisfies HarnessProfileChoicesResponseDto,
  // The server's harnesses: pi, installed and the default, and Claude Code, which is not installed.
  "/api/harnesses": {
    harnesses: [
      {
        id: "pi",
        label: "Pi",
        program: "pi",
        builtinProfile: "builtin:pi",
        default: true,
        efforts: "any",
        resumes: true,
        skills: "corvi",
        installed: true,
        programPath: "/usr/bin/pi",
        enabled: true,
      },
      {
        id: "claude",
        label: "Claude Code",
        program: "claude",
        builtinProfile: "builtin:claude",
        default: false,
        efforts: ["low", "medium", "high", "xhigh", "max"],
        resumes: true,
        skills: "corvi-keeps-own",
        installed: false,
        enabled: true,
        unavailable: "Claude Code is not installed here: `claude` is not on the PATH Corvi's panes get",
      },
    ],
  } satisfies HarnessCatalogResponseDto,
  "/api/repos": {
    path: "/home/me",
    entries: [{ path: "/home/me/Documents", name: "Documents", isRepo: false }],
  } satisfies DirectoryListingDto,
  "/api/repos/recent": { entries: [] } satisfies RecentRepositoriesDto,
  "/api/workspaces": workspaces,
  "/api/pages": { pages: [] } satisfies PagesResponseDto,
  "/api/terminals": { [CHANGE.id]: [window] } satisfies TerminalsResponseDto,
  "/api/terminals/host": { running: false, identity: null, stale: [] } satisfies HostStatusDto,
  "/api/machines": { machines: [LOCAL_MACHINE], unplaced: [] } satisfies MachinesResponseDto,
  "/api/container-images": { images: [] } satisfies BuiltImagesDto,
  [`/api/changes/${CHANGE.id}/runner`]: {
    target: { pool: "local/desk" },
    containers: [DEFAULT_CONTAINER_CHOICE],
    pools: [{ reference: "local/desk", label: "desk", local: true, connected: true, containers: false }],
  } satisfies RunnerChoicesDto,
  "/api/container-profiles": { containers: [DEFAULT_CONTAINER_CHOICE] },
  "/api/remotes/availability": {
    instance: "ui-corvi-test",
    revision: 0,
    availability: [],
  } satisfies RemoteAvailabilitySnapshotDto,
  "/api/app/update": appUpdate,
  "/api/settings": settings,
  // The configuration files, with none: a test that reads or edits them brings its own
  // (`fakeConfigFiles`).
  "/api/files/list": { entries: [] } satisfies TreeListing,
  "/api/config/index": { files: [] } satisfies ConfigIndex,
  // A checkout's `.corvi/` has no old `actions/` folder.
  "/api/config/actions-folder": { present: false } satisfies ActionsFolder,
  "/api/feedback": { entries: [] } satisfies FeedbackListDto,
  "/api/event-log": { events: [] } satisfies EventLogPageDto,
  "/api/tailscale": {
    available: false,
    running: false,
    error: "tailscale is not installed",
  } satisfies TailscaleStatusDto,
};
