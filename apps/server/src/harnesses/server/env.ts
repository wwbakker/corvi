/** Generating a pane's Pi environment and opening a harness window.
 *
 * Every launch regenerates the agent directory from the current files, logs its warnings once,
 * and hands the pane `PI_CODING_AGENT_DIR`. A pane that starts Pi automatically also gets the
 * warnings as its first line, printed before Pi draws anything.
 */
import { randomBytes } from "node:crypto";
import { realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { Effect, Result } from "effect";

import {
  describeHarnessProfileError,
  resolveHarnessProfile,
  resolveHarnessProfileByKey,
  type HarnessProfileResolutionError,
  type HarnessProfileWarning,
  type ResolvedHarnessProfile,
} from "@corvi/agents/harness-profile-discovery";
import {
  generatedEnvironmentDir,
  harnessProfileScopeRoot,
  resolveOverlayPaths,
} from "@corvi/agents/environment-generation";
import { isWithin } from "@corvi/agents/transcripts";
import {
  antigravityArgs,
  isClaudeEffort,
  OPENCODE_PANE_FLAGS,
  opencodeWindowLaunch,
} from "@corvi/agents/harness";
import {
  describeExtensionProblem,
  generateEnvironment,
  globalExtensionOf,
  inspectGlobalExtension,
  OPENCODE_CONFIG_CONTENT_ENV,
  opencodeModelEnvironment,
  type ExtensionDirs,
} from "@corvi/agents/node";
import { harnessProfileFieldsOf } from "@corvi/agents/subagent-profile";
import { findSubagentProfile } from "@corvi/agents/subagent-profile-discovery";
import type { SubagentRecord } from "@corvi/agents/instance";
import { keepsOwnSubagents } from "@corvi/contracts/change-workflow";
import type { OpenHarnessWindowDto, ResumeHarnessSessionDto } from "@corvi/contracts/harness-profiles";
import { BadRequestError } from "@corvi/contracts/errors";
import type { Change } from "@corvi/changes/record";
import { stateDir } from "@corvi/configuration/node";
import { changeDir } from "../../change/server/index.ts";
import { paneSettingsOf, UNSET_PANE, type PaneSettings } from "../../change-workflow/server/paneSettings.ts";
import { trustClaudeLaunch } from "./claudeTrust.ts";
import { configSourcesFor, workspaceConfigSources } from "../../capabilities/configFiles.ts";
import { settingsOf, type Workspace } from "../../workspace/server/index.ts";
import { currentPaneDirectory, newWindowRunningAsync } from "../../terminals/server/windows.ts";
import { discoverSubagentProfilesIn } from "../../subagents/server/run.ts";
import {
  DEFAULT_HARNESS_PROFILE_KEY,
  discoverHarnessProfilesIn,
  harnessProfileDiscoveryFor,
  harnessProfileScopeBaseFor,
  harnessProfileScopeRootsFor,
  resolvePaneHarnessProfile,
  resolveSubagentHarnessProfile,
  type SubagentHarnessProfileDecision,
} from "./selection.ts";
import { changeOwner, type TerminalOwner } from "../../terminals/server/owner.ts";
import { runtimeAgentExtensions } from "../../capabilities/runtime.ts";

/** One pane's generated environment. A non-Pi harness has no generated directory and an empty
 * environment, except for opencode's model: they run as they are, with only their flags applied. */
export type EnvironmentLaunch = {
  readonly dir?: string;
  readonly env: Record<string, string>;
  /** The discovery key, what a window records so two same-labelled harnesses stay distinct. */
  readonly key: string;
  readonly label: string;
  /** The one line to print before Pi starts, when there is a warning. */
  readonly warningsLine?: string;
};

const badHarness = (message: string): BadRequestError => new BadRequestError({ message });

/** One line for the pane: every warning, joined, with the harness profile it belongs to. */
export const warningsLineOf = (
  label: string,
  warnings: readonly HarnessProfileWarning[],
): string | undefined =>
  warnings.length === 0
    ? undefined
    : `harness profile "${label}": ${warnings.map((warning) => warning.message).join("; ")}`;

/** The Corvi log: one line per launch that had warnings, so a pane's broken environment is
 * findable after the fact. */
const logWarnings = (label: string, warnings: readonly HarnessProfileWarning[]): Effect.Effect<void> =>
  Effect.sync(() => {
    const line = warningsLineOf(label, warnings);
    if (line !== undefined) console.error(line);
  });

/** Whose environment is generated: the name its state is kept under, and where the profile's
 * relative paths resolve from. */
type EnvironmentSubject = {
  readonly stateId: string;
  readonly scopeBase: (resolved: ResolvedHarnessProfile) => Effect.Effect<string | undefined>;
};

const changeSubject = (change: Change): EnvironmentSubject => ({
  stateId: change.id,
  scopeBase: (resolved) => harnessProfileScopeBaseFor(change, resolved),
});

const generated = (
  change: Change,
  resolved: ResolvedHarnessProfile,
  options: { readonly dir?: string },
): Effect.Effect<EnvironmentLaunch, BadRequestError> =>
  generatedFor(changeSubject(change), resolved, options);

const generatedFor = (
  subject: EnvironmentSubject,
  resolved: ResolvedHarnessProfile,
  options: { readonly dir?: string },
): Effect.Effect<EnvironmentLaunch, BadRequestError> =>
  Effect.gen(function* () {
    // opencode, claude and antigravity have no generated environment: only their flags apply
    // (claude's and agy's model and effort), or for opencode's model a config layer. Warnings still
    // reach the log and the pane.
    if (resolved.harness !== "pi") {
      yield* logWarnings(resolved.label, resolved.warnings);
      const { model } = resolved.fields;
      const env: Record<string, string> =
        resolved.harness === "opencode" && model !== undefined
          ? opencodeModelEnvironment(process.env[OPENCODE_CONFIG_CONTENT_ENV], model)
          : {};
      return {
        env,
        key: resolved.key,
        label: resolved.label,
        ...(warningsLineOf(resolved.label, resolved.warnings) === undefined
          ? {}
          : { warningsLine: warningsLineOf(resolved.label, resolved.warnings) }),
      };
    }
    const scopeBase = yield* subject.scopeBase(resolved);
    const generatedEnvironment = yield* generateEnvironment({
      stateDir: stateDir(),
      changeId: subject.stateId,
      harnessProfile: resolved,
      ...(scopeBase === undefined ? {} : { scopeBase }),
      ...(options.dir === undefined ? {} : { dir: options.dir }),
    }).pipe(Effect.mapError((error) => badHarness(error.message)));
    const warningsLine = warningsLineOf(generatedEnvironment.view.label, generatedEnvironment.view.warnings);
    yield* logWarnings(generatedEnvironment.view.label, generatedEnvironment.view.warnings);
    return {
      dir: generatedEnvironment.dir,
      env: { PI_CODING_AGENT_DIR: generatedEnvironment.dir },
      key: generatedEnvironment.view.key,
      label: generatedEnvironment.view.label,
      ...(warningsLine === undefined ? {} : { warningsLine }),
    };
  });

/** The environment a shell or command pane of this change starts with: its user harness. */
export const userHarnessProfileLaunch = (change: Change): Effect.Effect<EnvironmentLaunch, BadRequestError> =>
  Effect.gen(function* () {
    const discovery = yield* harnessProfileDiscoveryFor(change);
    const selection = resolvePaneHarnessProfile(change, discovery, "user");
    if (Result.isFailure(selection.resolved)) {
      return yield* badHarness(
        `harness profile "${selection.key}": ${describeHarnessProfileError(selection.resolved.failure)}`,
      );
    }
    return yield* generated(change, selection.resolved.success, {});
  });

/** A harness profile resolved for a pane, with the environment generated for it. */
export type HarnessProfileLaunch = {
  readonly profile: ResolvedHarnessProfile;
  readonly launch: EnvironmentLaunch;
};

/** The harness profile key a workspace's orchestrator runs: the `orchestratorHarnessProfile`
 * setting, else the workspace's default user harness profile, else the built-in default. */
export const orchestratorHarnessProfileKey = (workspace: Workspace): string => {
  const settings = settingsOf(workspace);
  return (
    (settings.orchestratorHarnessProfile || undefined) ??
    settings.harnessProfileDefaults?.user ??
    DEFAULT_HARNESS_PROFILE_KEY
  );
};

/** The harness a workspace's orchestrator runs (`orchestratorHarnessProfileKey`), from the global
 * and workspace scopes. No change is involved, so there is no change selector and no repository
 * scope. `stateId` names where its generated environment is kept. */
export const orchestratorHarnessProfileLaunch = (
  workspace: Workspace,
  stateId: string,
): Effect.Effect<HarnessProfileLaunch, BadRequestError> =>
  Effect.gen(function* () {
    const roots = workspaceConfigSources(workspace);
    const discovery = yield* discoverHarnessProfilesIn(roots);
    const key = orchestratorHarnessProfileKey(workspace);
    const resolved = resolveHarnessProfileByKey(discovery, key);
    if (Result.isFailure(resolved)) {
      return yield* badHarness(`harness profile "${key}": ${describeHarnessProfileError(resolved.failure)}`);
    }
    const launch = yield* generatedFor(
      {
        stateId,
        scopeBase: (profile) => Effect.succeed(harnessProfileScopeRoot(profile, roots.bases)),
      },
      resolved.success,
      {},
    );
    return { profile: resolved.success, launch };
  });

/** The environment for a named harness key, as the new-terminal dialog selects one. */
export const harnessProfileLaunchByKey = (
  change: Change,
  key: string,
): Effect.Effect<EnvironmentLaunch, BadRequestError> =>
  Effect.gen(function* () {
    const discovery = yield* harnessProfileDiscoveryFor(change);
    const resolved = resolveHarnessProfileByKey(discovery, key);
    if (Result.isFailure(resolved)) {
      return yield* badHarness(`harness profile "${key}": ${describeHarnessProfileError(resolved.failure)}`);
    }
    return yield* generated(change, resolved.success, {});
  });

/** What a subagent's harness profile is decided from: the record's profile, pin and program. */
export type SubagentHarnessProfileSubject = Pick<
  SubagentRecord,
  "id" | "profile" | "harness" | "harnessProfileKey" | "harnessProfileFrom"
>;

/** One subagent's harness-profile decision, beside the record it was made for. */
export type SubagentHarnessProfileOutcome = {
  readonly record: SubagentHarnessProfileSubject;
  readonly decision: Result.Result<SubagentHarnessProfileDecision, HarnessProfileResolutionError>;
};

/** The harness profile each subagent runs in, decided from the current files: the profile it is
 * based on (or the pin it was created with), with the profile's current harness fields overlaid.
 * One discovery serves every record. A start and the subagent views both read it here, so what a
 * view names is what the next start runs. */
export const subagentHarnessProfileDecisions = (
  change: Change,
  records: readonly SubagentHarnessProfileSubject[],
): Effect.Effect<readonly SubagentHarnessProfileOutcome[]> =>
  Effect.gen(function* () {
    const profiles = yield* Effect.flatMap(configSourcesFor(change), discoverSubagentProfilesIn);
    const scopeRoots = yield* harnessProfileScopeRootsFor(change);
    const discovery = yield* harnessProfileDiscoveryFor(change);
    return records.map((record): SubagentHarnessProfileOutcome => {
      const match = findSubagentProfile(profiles, record.profile);
      const found = match.kind === "one" ? match.entry : undefined;
      const profile = found?.profile;
      const overlay =
        found === undefined || profile === undefined
          ? undefined
          : resolveOverlayPaths(
              harnessProfileFieldsOf(profile),
              harnessProfileScopeRoot(found, scopeRoots),
              homedir(),
            );
      const decision = resolveSubagentHarnessProfile({
        change,
        discovery,
        ...(profile === undefined ? {} : { profile }),
        ...(found === undefined ? {} : { profileFile: found }),
        record,
        ...(overlay === undefined ? {} : { overlay }),
      });
      return { record, decision };
    });
  });

/** A subagent's environment: its harness profile (`subagentHarnessProfileDecisions`). A pinned
 * profile that disappeared is a clear refusal. A default that runs another harness than the
 * profile asks for falls back to that harness's built-in profile, with a note in the Corvi log. */
export const subagentHarnessProfileLaunch = (
  change: Change,
  record: SubagentHarnessProfileSubject & Pick<SubagentRecord, "label">,
): Effect.Effect<EnvironmentLaunch, BadRequestError> =>
  Effect.gen(function* () {
    const decision = resolvedOne(yield* subagentHarnessProfileDecisions(change, [record]));
    if (Result.isFailure(decision)) {
      const pinned = record.harnessProfileKey ?? record.profile;
      return yield* badHarness(
        `harness profile "${pinned}": ${describeHarnessProfileError(decision.failure)}`,
      );
    }
    if (decision.success.note !== undefined)
      console.error(`subagent "${record.label}": ${decision.success.note}`);
    // A subagent's environment is its harness profile plus the profile's overlay, so it has its
    // own generated directory under the profile's; cleanup still walks the change's state.
    const dir = join(
      generatedEnvironmentDir(stateDir(), change.id, decision.success.resolved),
      "subagents",
      record.id,
    );
    return yield* generated(change, decision.success.resolved, { dir });
  });

/** The decision for the one record asked about. */
const resolvedOne = (
  outcomes: readonly SubagentHarnessProfileOutcome[],
): SubagentHarnessProfileOutcome["decision"] => {
  const [only] = outcomes;
  if (only === undefined) throw new Error("subagentHarnessProfileDecisions answered no decision");
  return only.decision;
};

const shell = (): string => process.env.SHELL ?? "/bin/sh";

/** A shell word, quoted for `/bin/sh -c`. */
const shellWord = (value: string): string => `'${value.replace(/'/g, `'\\''`)}'`;

/** A first message as a harness takes it on its command line, where a newline and a tab are text
 * and no other control character belongs. */
const firstMessageWord = (prompt: string): string =>
  shellWord(prompt.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ""));

/** Run a command through a shell, printing the warning line first when there is one. */
export const withWarningsLine = (command: readonly string[], warningsLine?: string): readonly string[] =>
  warningsLine === undefined
    ? command
    : [shell(), "-c", `printf '%s\\n' ${shellWord(warningsLine)}; exec ${command.map(shellWord).join(" ")}`];

/** How a harness window's program starts. */
export type HarnessWindowCommandOptions = {
  /** The window's working directory. */
  readonly directory: string;
  /** The profile's warnings, printed before the program starts. */
  readonly warningsLine?: string;
  /** The message the harness starts on. Every harness takes it on its command line, so it is never
   * typed into a program that has only just started and may not be reading yet. */
  readonly prompt?: string;
  /** Where the pane's questions and subagents go; the harness's own when absent. */
  readonly settings?: PaneSettings;
  /** A session of this harness to resume instead of starting a new one: pi's and opencode's
   * `--session`, claude's `--resume`. agy has no way to resume a session by id. */
  readonly resumeSessionId?: string;
  /** opencode only: the session a new window that starts on a prompt is opened in, made first with
   * the profile's model, and who submits the prompt: Corvi's plugin, when it is installed, or
   * opencode's own `--prompt` (`opencodeWindowLaunch`). */
  readonly newSession?: { readonly id: string; readonly submittedBy: "plugin" | "opencode" };
};

/** A new opencode session id, in the form opencode takes: `ses_` and 32 hex digits. */
const newOpencodeSessionId = (): string => `ses_${randomBytes(16).toString("hex")}`;

/** Who submits a new opencode window's first prompt: Corvi's plugin when it is installed in `dirs`,
 * else opencode's own `--prompt`. */
const firstPromptSubmitter = (dirs: ExtensionDirs | undefined): Effect.Effect<"plugin" | "opencode"> =>
  dirs === undefined
    ? Effect.succeed("opencode")
    : Effect.map(inspectGlobalExtension("opencode", dirs), (inspection) =>
        inspection._tag === "Installed" ? "plugin" : "opencode",
      );

/** The command a harness window runs: the profile's program, with the flags it applies — opencode
 * its own private server (its model is in the pane's environment, and a prompted window's session is
 * made with it first, see `newSession`), claude its model and effort, agy
 * its model, effort and the pane's directory trusted for the session, pi none — and the warning line
 * before it. Claude's Corvi plugin comes from the pane's environment (`CLAUDE_CODE_PLUGIN_DIRS`),
 * agy's from the plugin `bun run extension:install:antigravity` links; neither is a flag here. */
export const harnessWindowCommand = (
  harnessProfile: Pick<ResolvedHarnessProfile, "harness" | "fields">,
  {
    directory,
    warningsLine,
    prompt,
    settings = UNSET_PANE,
    resumeSessionId,
    newSession,
  }: HarnessWindowCommandOptions,
): string => {
  const warnings = warningsLine === undefined ? [] : [`printf '%s\\n' ${shellWord(warningsLine)};`];
  const pinned =
    harnessProfile.harness !== "opencode" ||
    prompt === undefined ||
    resumeSessionId !== undefined ||
    newSession === undefined
      ? undefined
      : opencodeWindowLaunch({
          sessionId: newSession.id,
          cwd: directory,
          ...(harnessProfile.fields.model === undefined ? {} : { model: harnessProfile.fields.model }),
          prompt,
          submittedBy: newSession.submittedBy,
        });
  if (pinned !== undefined)
    return [...warnings, `exec ${[pinned.command, ...pinned.args].map(shellWord).join(" ")}`].join(" ");
  // agy cannot resume by id: a resume is never asked of it (the session list has none of its).
  const resume =
    resumeSessionId === undefined || harnessProfile.harness === "antigravity"
      ? []
      : [`${harnessProfile.harness === "claude" ? "--resume" : "--session"} ${shellWord(resumeSessionId)}`];
  const { model, effort } = harnessProfile.fields;
  const disallowed = claudeDisallowedTools(settings);
  const program = harnessProfile.harness === "antigravity" ? "agy" : harnessProfile.harness;
  const flags =
    harnessProfile.harness === "claude"
      ? [
          ...(model === undefined ? [] : [`--model ${shellWord(model)}`]),
          // A level claude does not accept is a warning on the profile, and is not passed.
          ...(effort === undefined || !isClaudeEffort(effort) ? [] : [`--effort ${shellWord(effort)}`]),
          ...(disallowed.length === 0 ? [] : [`--disallowedTools ${disallowed.join(",")}`]),
        ]
      : harnessProfile.harness === "antigravity"
        ? antigravityArgs({
            cwd: directory,
            ...(model === undefined ? {} : { model }),
            ...(effort === undefined ? {} : { effort }),
          }).map(shellWord)
        : harnessProfile.harness === "opencode"
          ? [...OPENCODE_PANE_FLAGS]
          : [];
  const firstMessage =
    prompt === undefined
      ? []
      : harnessProfile.harness === "claude" || harnessProfile.harness === "pi"
        ? // `--` so a message that begins with `-` is not read as a flag.
          ["--", firstMessageWord(prompt)]
        : harnessProfile.harness === "antigravity"
          ? ["-i", firstMessageWord(prompt)]
          : ["--prompt", firstMessageWord(prompt)];
  return [...warnings, `exec ${program}`, ...flags, ...resume, ...firstMessage].join(" ");
};

/** Claude Code's own tool for asking the user, which blocks the turn until they answer. */
const CLAUDE_QUESTION_TOOL = "AskUserQuestion";

/** Claude Code's own tools that start subagents. `Agent` covers its older name, `Task`, which is an
 * alias of it; `Workflow` runs several, and is offered only to some sessions (denying a tool that
 * is not there is no error). Checked against `claude` 2.1.337. */
const CLAUDE_SUBAGENT_TOOLS = ["Agent", "Workflow"];

/** The tools Claude starts without. Questions through Corvi: without its own question tool the agent
 * cannot stop to ask in the terminal, which is the point. Delegation to Corvi's subagents or to
 * none: without its own. */
const claudeDisallowedTools = ({ questions, subagents }: PaneSettings): readonly string[] => [
  ...(questions === "corvi" ? [CLAUDE_QUESTION_TOOL] : []),
  ...(keepsOwnSubagents(subagents) ? [] : CLAUDE_SUBAGENT_TOOLS),
];

/** What opens a window: the real host, or a test's capture. */
export type OpenHarnessWindow = (
  owner: TerminalOwner,
  directory: string,
  command: string,
  options: {
    readonly cwd: string;
    readonly env: Record<string, string>;
    readonly harness?: string;
    readonly agent?: string;
    readonly agentSession?: ResumeHarnessSessionDto;
    readonly envDir?: string;
    readonly intent?: "activate" | "background";
    readonly announce?: { readonly label: string; readonly notify: boolean };
  },
) => Promise<string>;

/** How a harness window starts: whether it takes the active tab (the user opened it) or stays in
 * the background (work started for them), and the message the harness starts on, if any. */
export type HarnessWindowStart = {
  readonly intent: "activate" | "background";
  readonly prompt?: string;
  /** Where the global extensions are linked, when the window must report its agent's state to
   * Corvi: a harness whose reporter loads from a global link (agy, opencode) is then refused while
   * that link is missing, as a subagent's start is. Work started for the user counts on the
   * reports (the orchestrator's slots do); a window the user opens does not, and checks nothing. */
  readonly reporterDirs?: ExtensionDirs;
};

const USER_OPENED: HarnessWindowStart = { intent: "activate" };

/** Why an agent on `harness` would never report its state to Corvi, or undefined when nothing
 * stands in the way. Only agy and opencode depend on a global link; claude and pi load Corvi's
 * extension from the running checkout in every pane. */
const reporterProblem = (
  harness: ResolvedHarnessProfile["harness"],
  dirs: ExtensionDirs,
): Effect.Effect<string | undefined> => {
  const extension = globalExtensionOf(harness);
  if (extension === undefined) return Effect.succeed(undefined);
  return Effect.map(inspectGlobalExtension(extension, dirs), (inspection) => {
    const problem = describeExtensionProblem(extension, inspection);
    return problem === undefined
      ? undefined
      : `an agent on ${harness} here would never tell Corvi whether it is working: ${problem}`;
  });
};

/** Open the new-terminal dialog's harness window: the profile's program, in the chosen directory (the
 * change root for the `change`/`current` sentinels), named after the harness. Returns the
 * registry window id. */
export const openHarnessWindow = (
  change: Change,
  input: OpenHarnessWindowDto,
  open: OpenHarnessWindow = newWindowRunningAsync,
  start: HarnessWindowStart = USER_OPENED,
): Effect.Effect<{ readonly window: string }, BadRequestError> =>
  Effect.gen(function* () {
    const discovery = yield* harnessProfileDiscoveryFor(change);
    const byKey = resolveHarnessProfileByKey(discovery, input.harnessProfile);
    const resolved = Result.isSuccess(byKey) ? byKey : resolveHarnessProfile(discovery, input.harnessProfile);
    if (Result.isFailure(resolved)) {
      return yield* badHarness(
        `harness profile "${input.harnessProfile}": ${describeHarnessProfileError(resolved.failure)}`,
      );
    }
    const harnessProfile = resolved.success;
    const root = changeDir(change);
    if (input.resume !== undefined) {
      // A session is resumed by its own harness, in the directory it ran in: the change's.
      if (input.resume.harness !== harnessProfile.harness) {
        return yield* badHarness(
          `a ${input.resume.harness} session cannot be resumed by harness profile "${harnessProfile.label}" (${harnessProfile.harness})`,
        );
      }
      // The change's directory as configured, and as the OS reports it: a harness records the path
      // its process saw.
      const real = yield* Effect.promise(() => realpath(root).catch(() => root));
      // Normalized first: `..` must not walk out of the change behind a prefix that looks inside it.
      const directory =
        input.directory === undefined || !isAbsolute(input.directory) ? undefined : resolve(input.directory);
      if (directory === undefined || ![root, real].some((base) => isWithin(base, directory))) {
        return yield* badHarness("a resumed session opens in the directory it ran in, inside the change");
      }
    }
    if (start.reporterDirs !== undefined) {
      const problem = yield* reporterProblem(harnessProfile.harness, start.reporterDirs);
      if (problem !== undefined) return yield* badHarness(problem);
    }
    const launch = yield* generated(change, harnessProfile, {});
    // `change` and `current` are selector sentinels, never paths: with no current pane both mean
    // the change root. A literal relative path must never become a pty's cwd.
    // `current` is the active pane's directory, exactly as the shell route resolves it; `change`
    // (and an absent value) is the change root. `envDir` is always the root.
    const directory =
      input.directory === "current"
        ? yield* Effect.promise(() => currentPaneDirectory(changeOwner(change.id), root))
        : input.directory === undefined || input.directory === "change"
          ? root
          : resolve(input.directory);
    // Read when the pane is launched: the pane's tools and flags are fixed from here on.
    const settings = yield* paneSettingsOf(change);
    const newSession =
      harnessProfile.harness === "opencode" && start.prompt !== undefined && input.resume === undefined
        ? {
            id: newOpencodeSessionId(),
            submittedBy: yield* firstPromptSubmitter(start.reporterDirs ?? runtimeAgentExtensions()?.dirs),
          }
        : undefined;
    const command = harnessWindowCommand(harnessProfile, {
      directory,
      warningsLine: launch.warningsLine,
      prompt: start.prompt,
      settings,
      resumeSessionId: input.resume?.sessionId,
      ...(newSession === undefined ? {} : { newSession }),
    });
    if (harnessProfile.harness === "claude") yield* trustClaudeLaunch(change, directory, launch.env);
    const window = yield* Effect.tryPromise({
      try: () =>
        open(changeOwner(change.id), directory, command, {
          cwd: directory,
          envDir: root,
          // `CORVI_QUESTIONS` and `CORVI_SUBAGENTS` are the pane's own, set for every pane of the
          // change when it opens.
          env: launch.env,
          harness: launch.key,
          agent: harnessProfile.harness,
          ...(input.resume === undefined ? {} : { agentSession: input.resume }),
          // A harness window the user opened is their terminal: it takes the active tab. Its label
          // names it rather than asking for attention either way.
          intent: start.intent,
          announce: { label: launch.label, notify: false },
        }),
      catch: (error) => badHarness(error instanceof Error ? error.message : String(error)),
    });
    return { window };
  });
