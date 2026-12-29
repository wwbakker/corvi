import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";

import { kindsOf, memberOf, shapes, type Shape } from "@corvi/test-support/shapes";

/**
 * The window reads the API in types of its own, in `core/`. Here they are held field by field to `apps/api/shapes.json`,
 * as the server's real answers are by its suite (`tests/server`), so that a change of the API that the window has to
 * follow fails a test. A type inside another one is held where it is used.
 */

/** What the server answers. */
const READ: Readonly<Record<string, string>> = {
  WorkspacesAnswer: "WorkspacesResponse",
  Change: "ChangeWire",
  Window: "TerminalWindow",
  PlanDoc: "PlanDoc",
  Saved: "FileSaved",
  Profiles: "HarnessProfileListResponse",
  AgentSession: "HarnessSession",
  Questions: "QuestionsOverview",
  AnsweredChange: "ChangeQuestions",
  EventPage: "EventLogPage",
  FeedbackList: "FeedbackList",
  Pointer: "WorkflowPointer",
  FlowAnswer: "ChangeWorkflowResponse",
  FlowLibrary: "WorkflowLibrary",
  FlowSaved: "WorkflowSaved",
  RepoItems: "RepoItems",
  Widget: "Widget",
  CardInfo: "CardInfo",
  CheckoutFacts: "RepositoryView",
  Summary: "ChangeSummary",
  Progress: "CompletionProgress",
  RunResult: "RunResult",
  Provisioned: "ProvisionedChange",
  Ended: "CancelledResponse",
  Wizard: "WizardResponse",
  HarnessList: "HarnessProfileChoicesResponse",
  Directories: "DirectoryListing",
  BranchList: "Branches",
  Converted: "FeedbackConvertResult",
  Instance: "InstanceRecord",
  Runnable: "ScriptSummary",
  ExtensionSetting: "ExtensionSetting",
  TicketLink: "TicketRef",
  HubLink: "IssueRef",
  TreeListing: "TreeListing",
  FileList: "FileList",
  FileContent: "FileContent",
  FilePlaced: "FilePlaced",
  ActionsFolder: "ActionsFolder",
  ActionsSplit: "ActionsSplit",
  Deletion: "DeletionAssessment",
  LocalStatus: "LocalStatus",
  CommitResult: "CommitResult",
  Shelved: "Shelf",
  ShelveResult: "ShelveResult",
  ApplyResult: "ApplyShelfResult",
  ProjectList: "ProjectList",
  ProjectRecord: "ProjectDetail",
  ProjectImported: "ProjectImported",
  ScheduleList: "ScheduleList",
  ScheduleTimes: "ScheduleTimes",
  Overview: "OrchestratorOverview",
  OrchestratorStatus: "OrchestratorStatus",
  OrchestratorSettings: "OrchestratorSettings",
  TranscriptSummary: "TranscriptSummary",
  TranscriptEntry: "TranscriptEntry",
  Transcript: "Transcript",
  Subagents: "SubagentListResponse",
  ExtensionPages: "PagesResponse",
  Leftover: "Leftover",
  PowerState: "PowerState",
  PowerResults: "PowerArmResponse",
  UpdateStatus: "AppUpdateStatus",
  Phones: "Phones",
  PhoneInstall: "PhoneInstall",
  AppTrial: "AppTrial",
  AzureServices: "ServicesResponse",
  Deployments: "ServiceDeployments",
  MainBuilds: "MainBuildResponse",
  Buildable: "Buildable",
  PipelineBranches: "BranchesResponse",
  Harnesses: "HarnessCatalogResponse",
  Devices: "DevicesResponse",
  PairingCode: "PairingCodeResponse",
  Tailscale: "TailscaleStatus",
  Paired: "PairRemoteWorkspaceResponse",
  ConfigIndex: "ConfigIndex",
  References: "ConfigReferences",
  ConfigMoved: "ConfigMoved",
  ImportableSkills: "ImportableSkills",
  SkillsImported: "SkillImported",
  BuiltinsCopied: "BuiltinsCopied",
  ResolvedProfiles: "HarnessProfileChoicesResponse",
  Board: "Board",
  Ticket: "Issue",
  HubIssue: "GitHubIssue",
  Notice: "Notice",
  Availabilities: "RemoteAvailabilitySnapshot",
  PassedOn: "SourceEvent",
  HubListing: "GitHubIssues",
  HubMade: "GitHubIssueMade",
  Refusal: "Refused",
  Hurdle: "RefusedUntilForced",
  Extension: "SettingsExtension",
};

/** What the window sends. */
const SENT: Readonly<Record<string, string>> = {
  Text: "Text",
  DeployTarget: "DeployTarget",
  WindowAction: "WindowActionBody",
  PlanEdit: "PlanWriteBody",
  AnswersRequest: "QuestionsAnswerRequest",
  NewEntry: "FeedbackCreate",
  EntryPatch: "FeedbackUpdate",
  NewComment: "FeedbackCommentCreate",
  EntryMerge: "FeedbackMerge",
  Convert: "FeedbackConvertBody",
  FlowRequest: "WorkflowOperationRequest",
  AttachRequest: "WorkflowAttachRequest",
  FlowWrite: "WorkflowWriteRequest",
  FlowSaveAs: "WorkflowSaveAsRequest",
  WaitingAgent: "WorkflowWaitingAgentRequest",
  RunRequest: "RunRequest",
  AgentStart: "OpenHarnessWindow",
  ReposRequest: "ReposBody",
  Force: "ForceBody",
  NewChange: "CreateChangeBody",
  FileSave: "FileSaveBody",
  FileCreate: "FileCreateBody",
  ActionsSplitBody: "ActionsSplitBody",
  FileMove: "FileMoveBody",
  ShelveRequest: "ShelveBody",
  ProjectCreate: "ProjectCreate",
  ProjectClone: "ProjectClone",
  ProjectUpdate: "ProjectUpdate",
  ScheduleCreate: "ScheduleCreate",
  ScheduleUpdate: "ScheduleUpdate",
  ScheduleSwitch: "ScheduleUpdate",
  ScheduleApproval: "ScheduleApproval",
  OrchestratorValues: "OrchestratorSettingsPatch",
  SubagentSend: "SubagentSendRequest",
  PowerTargets: "PowerArmRequest",
  WorktreeInstall: "InstallWorktreeRequest",
  WorktreeTrial: "TryWorktreeRequest",
  InstallOnPhone: "InstallOnPhone",
  PairRequest: "PairRemoteWorkspaceRequest",
  ConfigMove: "ConfigMoveBody",
  SkillImport: "SkillImportBody",
  BuiltinsCopy: "BuiltinsCopyBody",
  CardAct: "CardAction",
  ChangePatch: "ChangePatch",
  CommitRequest: "CommitRequest",
  DeployRequest: "DeployRequest",
  NewHubIssue: "NewGitHubIssue",
  NewTicket: "NewIssue",
  ProfileChoice: "ChangePatch",
  ProjectMove: "ChangePatch",
  PushRequest: "PushRequest",
  ShelfRequest: "ApplyShelfRequest",
};

/** Those that are no answer or request, and what they are. */
const WITHOUT: Readonly<Record<string, string>> = { Habits: "the window's own file" };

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

/** What each plain type of Blood can hold. */
const SIMPLE: Readonly<Record<string, string>> = {
  str: "string",
  bool: "boolean",
  u64: "number",
  i64: "number",
  f32: "number",
  f64: "number",
};

type Members = Readonly<Record<string, Shape>>;
const plainOf = (kind: Shape): readonly string[] => {
  if (typeof kind === "string") return [kind];
  if (Array.isArray(kind)) return ["list"];
  return "=" in kind ? [...new Set((kind["="] as readonly unknown[]).map((it) => typeof it))] : ["object"];
};

const reached = new Set<string>();

/** What is wrong with a Blood type, when it holds what has this shape. */
const wrongs = (
  type: string,
  shape: Shape,
  at: string,
  isSent: boolean,
  seen: readonly string[] = [],
): readonly string[] => {
  const [, outer, inner] = /^(\w+)<(.*)>$/.exec(type) ?? [];
  if (outer === "Option") return wrongs(inner!, shape, at, isSent, seen);
  const kinds = kindsOf(shape).filter((kind) => kind !== "null");
  if (kinds.includes("unknown")) return [];
  if (outer === "Vec") {
    const lists = kinds.filter((kind) => Array.isArray(kind));
    if (lists.length === 0) return [`${at} is no list`];
    return lists.flatMap((list) => wrongs(inner!, list[0] as Shape, `${at}[]`, isSent, seen));
  }
  const objects = kinds.filter((kind): kind is Members => plainOf(kind)[0] === "object");
  if (outer === "Map") {
    const values = objects.flatMap((it) => (it["*"] === undefined ? [] : [it["*"]]));
    if (values.length === 0) return [`${at} is no map`];
    const own = inner!.slice(inner!.indexOf(",") + 1).trim();
    return values.flatMap((value) => wrongs(own, value, `${at}{}`, isSent, seen));
  }
  const simple = SIMPLE[type];
  if (simple !== undefined) {
    const others = kinds.flatMap(plainOf).filter((kind) => kind !== simple);
    return others.length === 0 ? [] : [`${at} is ${others}, not ${type}`];
  }
  const struct = type.replace(/^corvi_core\./, "");
  const fields = structs.get(struct);
  if (fields === undefined) return [`${at}: ${type} is not known here`];
  reached.add(struct);
  if (seen.includes(struct)) return [];
  if (objects.length === 0) return [`${at} is no object`];
  const isOpen = objects.some((it) => it["*"] !== undefined);
  const found = fields.flatMap((field) => {
    const here = `${at}.${field.name}`;
    const theirs = objects.map((it) => memberOf(it, field.name));
    const known = theirs.filter((it) => it !== undefined);
    if (known.length === 0)
      return isOpen || (field.canMiss && ELSEWHERE.has(here)) ? [] : [`${here} is in no shape`];
    const canMiss = theirs.some((it) => it === undefined || it.canMiss);
    return [
      ...(!isSent && canMiss && !field.canMiss ? [`${here} can be missing`] : []),
      ...known.flatMap((it) => wrongs(field.type, it.shape, here, isSent, [...seen, struct])),
    ];
  });
  // One of several shapes is sent by the code that knows which.
  if (!isSent || objects.length > 1) return found;
  const missing = Object.keys(objects[0]!)
    .filter((key) => key !== "*" && !key.endsWith("?"))
    .filter((key) => fields.find((field) => field.name === key)?.isLeftOut !== false)
    .map((key) => `${at}.${key} has to be sent`);
  return [...found, ...missing];
};

const held = (types: Readonly<Record<string, string>>, isSent: boolean): readonly string[] =>
  Object.entries(types).flatMap(([name, shape]) => wrongs(name, shape, name, isSent));

test("what the window reads is what the server answers", () => {
  expect(held(READ, false)).toEqual([]);
});

test("what the window sends is what the server takes", () => {
  expect(held(SENT, true)).toEqual([]);
});

test("every type of the API in the window is held to a shape", () => {
  held(READ, false);
  held(SENT, true);
  const loose = [...structs.keys()].filter((name) => !reached.has(name)).toSorted();
  expect(loose).toEqual(Object.keys(WITHOUT).toSorted());
});

const NEWS = (shapes.types["EventName"] as { readonly "=": readonly string[] })["="];

test("the news that makes a page of the window old is news that the server sends", () => {
  const list = /const SERVER_TOPICS[^=]*=([\s\S]*?)\n\]/.exec(
    readFileSync(new URL("news.blood", CORE), "utf8"),
  )![1]!;
  const named = [...list.matchAll(/\("([a-z-]+)", /g)].map(([, name]) => name!);
  // `notify` is shown at once.
  expect(named.toSorted()).toEqual(NEWS.filter((name) => name !== "notify").toSorted());
});
