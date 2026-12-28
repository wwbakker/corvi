import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import type { Schema } from "effect";

import * as api from "@corvi/contracts/api";
import * as availability from "@corvi/contracts/availability";
import * as browser from "@corvi/contracts/browser";
import * as flows from "@corvi/contracts/change-workflow";
import * as configs from "@corvi/contracts/config-files";
import * as devices from "@corvi/contracts/devices";
import * as events from "@corvi/contracts/event-log";
import * as stream from "@corvi/contracts/events";
import * as feedback from "@corvi/contracts/feedback";
import * as files from "@corvi/contracts/files";
import * as harnesses from "@corvi/contracts/harness-profiles";
import * as azure from "@corvi/contracts/integrations/azure-devops";
import * as hub from "@corvi/contracts/integrations/github-issues";
import * as jira from "@corvi/contracts/integrations/jira";
import * as leftovers from "@corvi/contracts/integrations/leftovers";
import * as review from "@corvi/contracts/integrations/review";
import * as instance from "@corvi/contracts/instance";
import * as orchestrator from "@corvi/contracts/orchestrator";
import * as power from "@corvi/contracts/power";
import * as projects from "@corvi/contracts/projects";
import * as questions from "@corvi/contracts/questions";
import * as schedules from "@corvi/contracts/schedules";
import * as actions from "@corvi/contracts/scripts-and-prompts";
import * as shelves from "@corvi/contracts/shelves";
import * as subagents from "@corvi/contracts/subagents";
import * as tailscale from "@corvi/contracts/tailscale";
import * as transcripts from "@corvi/contracts/transcripts";

/**
 * The window reads the API in Blood, which cannot use the contracts. Here the types it reads and writes, in
 * `core/`, are held to the contracts field by field, so that a change of the API that the window has to
 * follow fails a test. A type inside another one is held where it is used.
 */

type Contract = Schema.Decoder<unknown>;

/** What the server answers. */
const READ: Readonly<Record<string, Contract>> = {
  WorkspacesAnswer: api.WorkspacesResponseSchema,
  Change: api.ChangeWireSchema,
  Window: api.TerminalWindowSchema,
  BrowserTabs: browser.ChangeBrowserTabsSchema,
  BrowserOpened: browser.BrowserOpenedSchema,
  PlanDoc: api.PlanDocSchema,
  Saved: files.FileSavedSchema,
  Profiles: harnesses.HarnessProfileListResponseSchema,
  AgentSession: transcripts.HarnessSessionSchema,
  Questions: questions.QuestionsOverviewSchema,
  AnsweredChange: questions.ChangeQuestionsSchema,
  EventPage: events.EventLogPageSchema,
  FeedbackList: feedback.FeedbackListSchema,
  Pointer: flows.WorkflowPointerSchema,
  FlowAnswer: flows.ChangeWorkflowResponseSchema,
  FlowLibrary: flows.WorkflowLibrarySchema,
  FlowSaved: flows.WorkflowSavedSchema,
  RepoItems: api.RepoItemsSchema,
  Widget: api.WidgetSchema,
  CardInfo: api.CardInfoSchema,
  CheckoutFacts: api.RepositoryViewSchema,
  Summary: api.ChangeSummarySchema,
  Progress: api.CompletionProgressSchema,
  RunResult: actions.RunResultSchema,
  Provisioned: api.ProvisionedChangeSchema,
  Ended: api.CancelledResponseSchema,
  Wizard: api.WizardResponseSchema,
  HarnessList: harnesses.HarnessProfileChoicesResponseSchema,
  Directories: api.DirectoryListingSchema,
  BranchList: api.BranchesSchema,
  Converted: feedback.FeedbackConvertResultSchema,
  Instance: instance.InstanceRecordSchema,
  Runnable: actions.ScriptSummarySchema,
  ExtensionSetting: api.ExtensionSettingSchema,
  TicketLink: jira.TicketRefSchema,
  HubLink: hub.IssueRefSchema,
  TreeListing: files.TreeListingSchema,
  FileList: files.FileListSchema,
  FileContent: files.FileContentSchema,
  FilePlaced: files.FilePlacedSchema,
  ActionsFolder: configs.ActionsFolderSchema,
  ActionsSplit: configs.ActionsSplitSchema,
  Deletion: files.DeletionAssessmentSchema,
  LocalStatus: review.LocalStatusSchema,
  CommitResult: review.CommitResultSchema,
  Shelved: shelves.ShelfSchema,
  ShelveResult: shelves.ShelveResultSchema,
  ApplyResult: shelves.ApplyShelfResultSchema,
  ProjectList: projects.ProjectListSchema,
  ProjectRecord: projects.ProjectDetailSchema,
  ScheduleList: schedules.ScheduleListSchema,
  ScheduleTimes: schedules.ScheduleTimesSchema,
  Overview: orchestrator.OrchestratorOverviewSchema,
  OrchestratorStatus: orchestrator.OrchestratorStatusSchema,
  StandingAgent: orchestrator.OrchestratorPaneSchema,
  OrchestratorSettings: orchestrator.OrchestratorSettingsSchema,
  TranscriptSummary: transcripts.TranscriptSummarySchema,
  TranscriptEntry: transcripts.TranscriptEntrySchema,
  Transcript: transcripts.TranscriptSchema,
  Subagents: subagents.SubagentListResponseSchema,
  ExtensionPages: api.PagesResponseSchema,
  Leftover: leftovers.LeftoverSchema,
  PowerState: power.PowerStateSchema,
  PowerResults: power.PowerArmResponseSchema,
  UpdateStatus: api.AppUpdateStatusSchema,
  AzureServices: azure.ServicesResponseSchema,
  Deployments: azure.ServiceDeploymentsSchema,
  MainBuilds: azure.MainBuildResponseSchema,
  Buildable: azure.BuildableSchema,
  PipelineBranches: azure.BranchesResponseSchema,
  Harnesses: harnesses.HarnessCatalogResponseSchema,
  Devices: devices.DevicesResponseSchema,
  PairingCode: devices.PairingCodeResponseSchema,
  Tailscale: tailscale.TailscaleStatusSchema,
  Paired: api.PairRemoteWorkspaceResponseSchema,
  ConfigIndex: configs.ConfigIndexSchema,
  References: configs.ConfigReferencesSchema,
  ConfigMoved: configs.ConfigMovedSchema,
  ImportableSkills: configs.ImportableSkillsSchema,
  SkillsImported: configs.SkillImportedSchema,
  ResolvedProfiles: harnesses.HarnessProfileChoicesResponseSchema,
  Board: jira.BoardSchema,
  Ticket: jira.IssueSchema,
  HubIssue: hub.GitHubIssueSchema,
  Notice: events.NoticeSchema,
  Availabilities: availability.RemoteAvailabilitySnapshotSchema,
  PassedOn: stream.SourceEventSchema,
};

/** What the window sends. */
const SENT: Readonly<Record<string, Contract>> = {
  BrowserOpen: browser.BrowserOpenRequestSchema,
  BrowserRename: browser.BrowserUpdateRequestSchema,
  BrowserPlaces: browser.BrowserPlaceRequestSchema,
  Text: api.TextSchema,
  DeployTarget: azure.DeployTargetSchema,
  WindowAction: api.WindowActionBodySchema,
  PlanEdit: api.PlanWriteBodySchema,
  AnswersRequest: questions.QuestionsAnswerRequestSchema,
  NewEntry: feedback.FeedbackCreateSchema,
  EntryPatch: feedback.FeedbackUpdateSchema,
  NewComment: feedback.FeedbackCommentCreateSchema,
  EntryMerge: feedback.FeedbackMergeSchema,
  Convert: feedback.FeedbackConvertBodySchema,
  FlowRequest: flows.WorkflowOperationRequestSchema,
  AttachRequest: flows.WorkflowAttachRequestSchema,
  FlowWrite: flows.WorkflowWriteRequestSchema,
  FlowSaveAs: flows.WorkflowSaveAsRequestSchema,
  WaitingAgent: flows.WorkflowWaitingAgentRequestSchema,
  RunRequest: actions.RunRequestSchema,
  AgentStart: harnesses.OpenHarnessWindowSchema,
  ReposRequest: api.ReposBodySchema,
  Force: api.ForceBodySchema,
  NewChange: api.CreateChangeBodySchema,
  FileSave: files.FileSaveBodySchema,
  FileCreate: files.FileCreateBodySchema,
  ActionsSplitBody: configs.ActionsSplitBodySchema,
  FileMove: files.FileMoveBodySchema,
  ShelveRequest: shelves.ShelveBodySchema,
  ProjectCreate: projects.ProjectCreateSchema,
  ProjectUpdate: projects.ProjectUpdateSchema,
  ScheduleCreate: schedules.ScheduleCreateSchema,
  ScheduleUpdate: schedules.ScheduleUpdateSchema,
  ScheduleSwitch: schedules.ScheduleUpdateSchema,
  OrchestratorValues: orchestrator.OrchestratorSettingsPatchSchema,
  SubagentSend: subagents.SubagentSendRequestSchema,
  PowerTargets: power.PowerArmRequestSchema,
  WorktreeInstall: api.InstallWorktreeRequestSchema,
  PairRequest: api.PairRemoteWorkspaceRequestSchema,
  ConfigMove: configs.ConfigMoveBodySchema,
  SkillImport: configs.SkillImportBodySchema,
};

/** Those that no contract describes, and where they come from. */
const WITHOUT: Readonly<Record<string, string>> = {
  CardAct: "the server's route of a card's action",
  ChangePatch: "the server's route of a change",
  CommitRequest: "a type beside the contracts of the review",
  DeployRequest: "the server's route of a deployment",
  Extension: "the server's list of integrations",
  Habits: "the window's own file",
  HubListing: "the server's route of GitHub's issues",
  HubMade: "the server's route of GitHub's issues",
  Hurdle: "the body of a refusal",
  NewHubIssue: "the server's route of GitHub's issues",
  NewTicket: "the server's route of Jira's issues",
  ProfileChoice: "the server's route of a change's harness profiles",
  ProjectMove: "the server's route of a change",
  PushRequest: "the server's route of the review",
  Reason: "the body of a refusal",
  Refusal: "the body of a refusal",
  ShelfRequest: "the server's route of the shelves",
  ToMerge: "the body of a refusal",
};

/** Read by one Blood type in several places, and only said in some of them. */
const ELSEWHERE: ReadonlySet<string> = new Set([
  "ProjectList.projects[].history",
  "OrchestratorStatus.others[].state",
  "UpdateStatus.progress.forced",
  "UpdateStatus.progress.overridden",
]);

type Field = {
  readonly name: string;
  /** Whether it can be read without. */
  readonly canMiss: boolean;
  /** Whether it is left out when it is empty. */
  readonly isLeftOut: boolean;
  readonly type: string;
};

const CORE = new URL("../core/", import.meta.url);
const TYPE = String.raw`[\w.]+(?:<(?:[^<>]|<(?:[^<>]|<[^<>]*>)*>)*>)?`;

const structs = new Map<string, readonly Field[]>();
for (const name of readdirSync(CORE).filter((it) => it.endsWith(".blood") && !it.endsWith("_tests.blood"))) {
  const source = readFileSync(new URL(name, CORE), "utf8").replace(/^\s*\/\/\/.*$/gm, "");
  for (const [, struct, body] of source.matchAll(
    /@derive\(std\.Json[^)]*\)\s*(?:pub )?struct (\w+) \{([^}]*)\}/g,
  )) {
    const fields = [
      ...body!.matchAll(new RegExp(String.raw`(?:@std\.Json\(([^)]*)\)\s*)?(\w+): (${TYPE})( =)?`, "g")),
    ].map(([, how = "", own, type, fallback]): Field => {
      const renamed = /rename: "([^"]+)"/.exec(how)?.[1];
      return {
        name: renamed ?? own!,
        canMiss: how.includes("omit_empty") || type!.startsWith("Option<") || fallback !== undefined,
        isLeftOut: how.includes("omit_empty"),
        type: type!,
      };
    });
    structs.set(struct!, fields);
  }
}

/** As much of the contract's own tree as is needed here. */
interface Node {
  readonly _tag: string;
  readonly context?: { readonly isOptional?: boolean };
  readonly types?: readonly Node[];
  readonly rest?: readonly Node[];
  readonly propertySignatures?: readonly { readonly name: string; readonly type: Node }[];
  readonly indexSignatures?: readonly { readonly type: Node }[];
  readonly thunk?: () => Node;
}

/** What a value can be, without there being none. */
const kinds = (node: Node): readonly Node[] => {
  if (node._tag === "Suspend") return kinds(node.thunk!());
  if (node._tag === "Union") return node.types!.flatMap(kinds);
  return node._tag === "Undefined" || node._tag === "Null" ? [] : [node];
};

const SIMPLE: Readonly<Record<string, readonly string[]>> = {
  str: ["String", "Literal"],
  bool: ["Boolean", "Literal"],
  u64: ["Number", "Literal"],
  i64: ["Number", "Literal"],
  f32: ["Number"],
  f64: ["Number"],
};

const reached = new Set<string>();

/** What is wrong with a Blood type, when it holds what the contract says at `at`. */
const wrongs = (
  type: string,
  node: Node,
  at: string,
  isSent: boolean,
  seen: readonly string[] = [],
): readonly string[] => {
  const [, outer, inner] = /^(\w+)<(.*)>$/.exec(type) ?? [];
  if (outer === "Option") return wrongs(inner!, node, at, isSent, seen);
  const all = kinds(node);
  if (all.some((it) => it._tag === "Unknown")) return [];
  if (outer === "Vec") {
    const lists = all.filter((it) => it._tag === "Arrays");
    if (lists.length === 0) return [`${at} is no list`];
    return lists.flatMap((it) => it.rest!.flatMap((one) => wrongs(inner!, one, `${at}[]`, isSent, seen)));
  }
  if (outer === "Map") {
    const maps = all.flatMap((it) => it.indexSignatures ?? []);
    if (maps.length === 0) return [`${at} is no map`];
    const value = inner!.slice(inner!.indexOf(",") + 1).trim();
    return maps.flatMap((it) => wrongs(value, it.type, `${at}{}`, isSent, seen));
  }
  const simple = SIMPLE[type];
  if (simple !== undefined)
    return all.every((it) => simple.includes(it._tag))
      ? []
      : [`${at} is ${all.map((it) => it._tag)}, not ${type}`];
  const struct = type.replace(/^corvi_core\./, "");
  const fields = structs.get(struct);
  if (fields === undefined) return [`${at}: ${type} is not known here`];
  reached.add(struct);
  if (seen.includes(struct)) return [];
  const members = all.filter((it) => it._tag === "Objects").map((it) => it.propertySignatures!);
  const isOpen = all.some((it) => (it.indexSignatures ?? []).length > 0);
  if (members.length === 0) return [`${at} is no object`];
  const found = fields.flatMap((field) => {
    const here = `${at}.${field.name}`;
    const theirs = members.map((it) => it.find(({ name }) => name === field.name));
    const known = theirs.filter((it) => it !== undefined);
    if (known.length === 0 && isOpen) return [];
    if (known.length === 0 && field.canMiss && ELSEWHERE.has(here)) return [];
    if (known.length === 0) return [`${here} is not in the contract`];
    const canMiss = theirs.some((it) => it === undefined || it.type.context?.isOptional === true);
    return [
      ...(!isSent && canMiss && !field.canMiss ? [`${here} can be missing`] : []),
      ...known.flatMap((it) => wrongs(field.type, it.type, here, isSent, [...seen, struct])),
    ];
  });
  // One of several shapes is sent by the code that knows which.
  if (!isSent || members.length > 1) return found;
  const missing = members[0]!
    .filter(({ type: own }) => own.context?.isOptional !== true)
    .filter(({ name }) => fields.find((field) => field.name === name)?.isLeftOut !== false)
    .map(({ name }) => `${at}.${name} has to be sent`);
  return [...found, ...missing];
};

const held = (types: Readonly<Record<string, Contract>>, isSent: boolean): readonly string[] =>
  Object.entries(types).flatMap(([name, contract]) =>
    wrongs(name, contract.ast as unknown as Node, name, isSent),
  );

test("what the window reads is what the contracts say", () => {
  expect(held(READ, false)).toEqual([]);
});

test("what the window sends is what the contracts ask", () => {
  expect(held(SENT, true)).toEqual([]);
});

test("every type of the API in the window is held to a contract", () => {
  held(READ, false);
  held(SENT, true);
  const loose = [...structs.keys()].filter((name) => !reached.has(name)).toSorted();
  expect(loose).toEqual(Object.keys(WITHOUT).toSorted());
});

test("the news that makes a page of the window old is news that the server sends", () => {
  const list = /const SERVER_TOPICS[^=]*=([\s\S]*?)\n\]/.exec(
    readFileSync(new URL("news.blood", CORE), "utf8"),
  )![1]!;
  const named = [...list.matchAll(/\("([a-z-]+)", /g)].map(([, name]) => name!);
  // `notify` is shown at once, and `browser-reads` asks for what a web page holds of a tab: this window has none.
  expect(named.toSorted()).toEqual(
    stream.EventNameSchema.literals
      .filter((name) => name !== "notify" && name !== "browser-reads")
      .toSorted(),
  );
});
