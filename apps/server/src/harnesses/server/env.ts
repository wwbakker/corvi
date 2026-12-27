/** Generating a pane's harness environment and opening a harness window.
 *
 * Every launch regenerates a generated environment from the current files (for a harness that has
 * one), logs its warnings once, and hands the pane the variables its harness names. A pane that
 * starts its program automatically also gets the warnings as its first line, printed before the
 * program draws anything. What differs per harness is its implementation's
 * (`integrations/<harness>/harness`, listed in `../registry.ts`); nothing here names one.
 */
import { availabilityOf, currentAvailabilityInputs, refuseDisabled } from "./availability.ts";
import { HARNESSES } from "../registry.ts";
import { createHash } from "node:crypto";
import { realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { Effect, Result } from "effect";

import {
  describeHarnessProfileError,
  resolveHarnessProfile,
  resolveHarnessProfileByKey,
  type HarnessProfileDiscovery,
  type HarnessProfileResolutionError,
  type HarnessProfileWarning,
  type ResolvedHarnessProfile,
} from "@corvi/agents/harness-profile-discovery";
import {
  environmentStateDir,
  generatedEnvironmentDir,
  harnessProfileScopeRoot,
  resolveOverlayPaths,
} from "@corvi/agents/environment-generation";
import { resolveSkillsSection, selectCorviSkills, type CorviSkill } from "@corvi/agents/skills";
import type { HarnessProfileSkillsSection } from "@corvi/agents/harness-profile-fields";
import { isWithin } from "@corvi/agents/transcripts";
import { shellWord, type HarnessImplementation } from "@corvi/agents/harnesses";
import {
  describeExtensionProblem,
  inspectGlobalExtension,
  writeSkillsDelivery,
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
import { SKILLS_DIR_VARIABLE } from "../../terminals/server/window-env.ts";
import { changeDir } from "../../change/server/index.ts";
import { paneSettingsOf, UNSET_PANE, type PaneSettings } from "../../change-workflow/server/paneSettings.ts";
import { trustUnder } from "./trust.ts";
import { implementationOf } from "./implementation.ts";
import {
  configSourcesFor,
  skillsIn,
  workspaceConfigSources,
  type ConfigSources,
} from "../../capabilities/configFiles.ts";
import { settingsOf, workspaceOf, type Workspace } from "../../workspace/server/index.ts";
import { currentPaneDirectory, newWindowRunningAsync } from "../../terminals/server/windows.ts";
import { discoverSubagentProfilesIn } from "../../subagents/server/run.ts";
import {
  defaultHarnessProfile,
  programProfileKey,
  discoverHarnessProfilesIn,
  harnessProfileDiscoveryFor,
  harnessProfileScopeBaseFor,
  harnessProfileScopeRootsFor,
  selectedHarnessProfileKey,
  resolveSubagentHarnessProfile,
  type SubagentHarnessProfileDecision,
} from "./selection.ts";
import { changeOwner, ownerKey, projectOwner, type TerminalOwner } from "../../terminals/server/owner.ts";
import { runtimeAgentExtensions } from "../../capabilities/runtime.ts";

/** One pane's environment: a generated directory and the variables that name it, for a harness
 * that has one; otherwise only the variables its implementation adds for the profile. */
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

/** Whose environment is generated: the name its state is kept under, where the profile's
 * relative paths resolve from, and the Corvi skills it can be given. */
type EnvironmentSubject = {
  readonly stateId: string;
  readonly scopeBase: (resolved: ResolvedHarnessProfile) => Effect.Effect<string | undefined>;
  readonly skills: Effect.Effect<readonly CorviSkill[]>;
};

/** A change's panes get the workspace's skills and those of the change's own checkouts. */
const changeSubject = (change: Change): EnvironmentSubject => ({
  stateId: change.id,
  scopeBase: (resolved) => harnessProfileScopeBaseFor(change, resolved),
  skills: corviSkillsFor(change),
});

/** Panes of no change get the workspace's skills only. `stateId` names where their environment is kept. */
const workspaceSubject = (sources: ConfigSources, stateId: string): EnvironmentSubject => ({
  stateId,
  scopeBase: (resolved) => Effect.succeed(harnessProfileScopeRoot(resolved, sources.bases)),
  skills: Effect.map(skillsIn(sources), (found) => found.skills),
});

/** The Corvi skills a change's panes can be given: the workspace's and its checkouts'. */
export const corviSkillsFor = (change: Change): Effect.Effect<readonly CorviSkill[]> =>
  Effect.map(Effect.flatMap(configSourcesFor(change), skillsIn), (found) => found.skills);

/** The folder of Corvi's skills a pane with this profile gets, written for the launch: those its
 * skills section picks (`selectCorviSkills`, its paths made absolute), or none. */
const skillsDelivery = (
  subject: EnvironmentSubject,
  section: HarnessProfileSkillsSection,
  corviSkills: readonly CorviSkill[],
): Effect.Effect<{ readonly dir?: string; readonly names: readonly string[] }, BadRequestError> =>
  Effect.gen(function* () {
    const delivered = selectCorviSkills(corviSkills, section);
    const dir = yield* writeSkillsDelivery({
      root: join(environmentStateDir(stateDir(), subject.stateId), "skills"),
      skills: delivered,
      files: HARNESSES.all.flatMap((harness) => harness.skills?.folderFiles ?? []),
    }).pipe(Effect.mapError((error) => badHarness(`Corvi's skills: ${error.message}`)));
    return { ...(dir === undefined ? {} : { dir }), names: delivered.map((skill) => skill.name) };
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
    // A harness without a generated environment runs as it is, with only its flags and the
    // variables its implementation adds for the profile. Warnings still reach the log and the pane.
    const implementation = implementationOf(resolved.harness);
    const generator = implementation.generatedEnvironment;
    const corviSkills = yield* subject.skills;
    const scopeBase = yield* subject.scopeBase(resolved);
    const skills = yield* skillsDelivery(
      subject,
      resolveSkillsSection(resolved.fields.skills, scopeBase, homedir()),
      corviSkills,
    );
    // Every program in the pane that takes skills reads them from here, one typed by hand included.
    const skillsVariables: Record<string, string> =
      skills.dir === undefined ? {} : { [SKILLS_DIR_VARIABLE]: skills.dir };
    if (generator === undefined) {
      yield* logWarnings(resolved.label, resolved.warnings);
      const env: Record<string, string> = {
        ...implementation.profileVariables(resolved.fields, process.env, { corviSkills: skills.names }),
        ...skillsVariables,
      };
      return {
        env,
        key: resolved.key,
        label: resolved.label,
        ...(warningsLineOf(resolved.label, resolved.warnings) === undefined
          ? {}
          : { warningsLine: warningsLineOf(resolved.label, resolved.warnings) }),
      };
    }
    const generatedEnvironment = yield* generator
      .generate({
        stateDir: stateDir(),
        changeId: subject.stateId,
        harnessProfile: resolved,
        ...(scopeBase === undefined ? {} : { scopeBase }),
        ...(options.dir === undefined ? {} : { dir: options.dir }),
        corviSkills,
      })
      .pipe(Effect.mapError((error) => badHarness(error.message)));
    const warningsLine = warningsLineOf(generatedEnvironment.view.label, generatedEnvironment.view.warnings);
    yield* logWarnings(generatedEnvironment.view.label, generatedEnvironment.view.warnings);
    return {
      dir: generatedEnvironment.dir,
      env: { ...generator.variables(generatedEnvironment.dir), ...skillsVariables },
      key: generatedEnvironment.view.key,
      label: generatedEnvironment.view.label,
      ...(warningsLine === undefined ? {} : { warningsLine }),
    };
  });

/** Whose panes harnesses open in, a change's or a project's, and what differs between the two: where
 * they open, which profiles there are, and what a pane is told. */
export type PaneScope = {
  readonly owner: TerminalOwner;
  /** The change's directory, or the project's folder. */
  readonly root: string;
  readonly workspace: Workspace;
  readonly subject: EnvironmentSubject;
  readonly discovery: Effect.Effect<HarnessProfileDiscovery>;
  /** The key of the profile a person's own pane starts. */
  readonly userKey: (discovery: HarnessProfileDiscovery) => string;
  /** Where the pane's questions and subagents go. */
  readonly settings: Effect.Effect<PaneSettings>;
  /** The directory the harness is told to trust everything under. */
  readonly trusted: string;
};

const changeScope = (change: Change): PaneScope => ({
  owner: changeOwner(change.id),
  root: changeDir(change),
  workspace: workspaceOf(change),
  subject: changeSubject(change),
  discovery: harnessProfileDiscoveryFor(change),
  userKey: (discovery) => selectedHarnessProfileKey(change, discovery, "user"),
  // Read when the pane is launched: the pane's tools and flags are fixed from there on.
  settings: paneSettingsOf(change),
  trusted: dirname(changeDir(change)),
});

/** A project's panes: the workspace's harness profiles and skills, since there is no checkout to
 * have any of its own, in the project's folder. Questions and subagents are the harness's own. */
export const projectScope = (workspace: Workspace, project: string, folder: string): PaneScope => {
  const owner = projectOwner(workspace.id, project);
  const sources = workspaceConfigSources(workspace);
  return {
    owner,
    root: folder,
    workspace,
    subject: workspaceSubject(sources, ownerKey(owner)),
    discovery: discoverHarnessProfilesIn(sources),
    userKey: (discovery) => userKeyIn(discovery, workspace),
    settings: Effect.succeed(UNSET_PANE),
    trusted: folder,
  };
};

/** The environment a shell or command pane of this change starts with: its user harness. A program
 * typed into the pane by hand is set up too: one whose environment is generated (pi) and is not the
 * user harness's program gets the environment of its own profile (`programProfileKey`), so it has Corvi's
 * extension and skills as well. The user harness's variables win. An installed program only; one
 * that cannot be generated is left to start as it would outside Corvi, with a line in the log. */
export const userHarnessProfileLaunch = (change: Change): Effect.Effect<EnvironmentLaunch, BadRequestError> =>
  userLaunchIn(changeScope(change));

/** The same, for whoever's pane it is. */
export const userLaunchIn = (scope: PaneScope): Effect.Effect<EnvironmentLaunch, BadRequestError> =>
  Effect.gen(function* () {
    const { subject } = scope;
    const discovery = yield* scope.discovery;
    const key = scope.userKey(discovery);
    const selected = resolveHarnessProfileByKey(discovery, key);
    if (Result.isFailure(selected)) {
      return yield* badHarness(`harness profile "${key}": ${describeHarnessProfileError(selected.failure)}`);
    }
    const own = yield* generatedFor(subject, selected.success, {});
    // Which skills a program in the pane gets is the pane's profile's choice, for one typed by hand
    // too: its skills section, its paths made absolute where it lives, stands in that program's profile's.
    const paneSkills = resolveSkillsSection(
      selected.success.fields.skills,
      yield* subject.scopeBase(selected.success),
      homedir(),
    );
    const availability = currentAvailabilityInputs(scope.workspace);
    const others: Record<string, string> = {};
    for (const harness of HARNESSES.all) {
      if (harness.generatedEnvironment === undefined || harness.id === selected.success.harness) continue;
      if (availabilityOf(harness, availability).unavailable !== undefined) continue;
      const program = resolveHarnessProfileByKey(discovery, programProfileKey(discovery, harness.id));
      if (Result.isFailure(program)) continue;
      const companion: ResolvedHarnessProfile = {
        ...program.success,
        fields: { ...program.success.fields, skills: paneSkills },
      };
      // Its own directory, under that profile's, named by the skills it was given: a shell's pi never
      // rewrites the one a window of the profile reads, nor one a shell with other skills
      // reads. The same skills make the same skills folder (`writeSkillsDelivery`) too.
      const dir = join(
        generatedEnvironmentDir(stateDir(), subject.stateId, program.success),
        "shells",
        createHash("sha256").update(JSON.stringify(paneSkills)).digest("hex").slice(0, 16),
      );
      const launch = yield* generatedFor(subject, companion, { dir }).pipe(
        Effect.catch((error) =>
          Effect.sync(() => {
            console.error(`${harness.label} in ${subject.stateId}'s shells: ${error.message}`);
            return undefined;
          }),
        ),
      );
      if (launch === undefined) continue;
      // The pane's own skills folder is named by the pane's launch.
      const { [SKILLS_DIR_VARIABLE]: _companionSkills, ...variables } = launch.env;
      Object.assign(others, variables);
    }
    return { ...own, env: { ...others, ...own.env } };
  });

/** A harness profile resolved for a pane, with the environment generated for it. */
export type HarnessProfileLaunch = {
  readonly profile: ResolvedHarnessProfile;
  readonly launch: EnvironmentLaunch;
};

/** The harness profile key a person's own agent runs where none is chosen: the workspace's default user
 * harness profile, else the unconfigured default. */
const userKeyIn = (discovery: HarnessProfileDiscovery, workspace: Workspace): string =>
  settingsOf(workspace).harnessProfileDefaults?.user ?? defaultHarnessProfile(discovery, workspace).key;

/** The harness profile key a workspace's orchestrator runs: the `orchestratorHarnessProfile`
 * setting, else the workspace's default user harness profile, else the unconfigured default. */
const orchestratorKeyIn = (discovery: HarnessProfileDiscovery, workspace: Workspace): string =>
  (settingsOf(workspace).orchestratorHarnessProfile || undefined) ?? userKeyIn(discovery, workspace);

/** The same, read from the workspace's files now. */
export const orchestratorHarnessProfileKey = (workspace: Workspace): Effect.Effect<string> =>
  Effect.map(discoverHarnessProfilesIn(workspaceConfigSources(workspace)), (discovery) =>
    orchestratorKeyIn(discovery, workspace),
  );

/** The harness an orchestrator runs (`orchestratorHarnessProfileKey`), from the global and workspace
 * scopes. No change is involved, so there is no change selector and no repository scope. `stateId` names
 * where its generated environment is kept. */
export const orchestratorHarnessProfileLaunch = (
  workspace: Workspace,
  stateId: string,
): Effect.Effect<HarnessProfileLaunch, BadRequestError> =>
  Effect.gen(function* () {
    const roots = workspaceConfigSources(workspace);
    const discovery = yield* discoverHarnessProfilesIn(roots);
    const key = orchestratorKeyIn(discovery, workspace);
    const resolved = resolveHarnessProfileByKey(discovery, key);
    if (Result.isFailure(resolved)) {
      return yield* badHarness(`harness profile "${key}": ${describeHarnessProfileError(resolved.failure)}`);
    }
    // Refused before anything is generated for it.
    yield* refuseDisabled(resolved.success.harness, currentAvailabilityInputs(workspace));
    const launch = yield* generatedFor(workspaceSubject(roots, stateId), resolved.success, {});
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
 * profile asks for falls back to that harness's own profile, with a note in the Corvi log. */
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
  /** A session of this harness to resume instead of starting one, for a harness that resumes by
   * id. */
  readonly resumeSessionId?: string;
  /** For a harness whose prompted window opens a session made first: that session, and whether
   * Corvi's global extension is installed to submit the prompt. */
  readonly newSession?: { readonly id: string; readonly extensionInstalled: boolean };
};

/** Whether a harness's global extension is installed in `dirs`: it then submits a prompted
 * window's first prompt. */
const extensionInstalled = (
  harness: HarnessImplementation,
  dirs: ExtensionDirs | undefined,
): Effect.Effect<boolean> =>
  dirs === undefined || harness.globalExtension === undefined
    ? Effect.succeed(false)
    : Effect.map(
        inspectGlobalExtension(harness.globalExtension, dirs),
        (inspection) => inspection._tag === "Installed",
      );

/** The command a harness window runs: the profile's program, with the flags its implementation
 * applies for the profile, the pane's tools, the first message and a resume, and the warning line
 * before it. */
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
  const implementation = implementationOf(harnessProfile.harness);
  const warnings = warningsLine === undefined ? [] : [`printf '%s\\n' ${shellWord(warningsLine)};`];
  const { model, effort } = harnessProfile.fields;
  const command = implementation.windowCommand({
    directory,
    ...(model === undefined ? {} : { model }),
    ...(effort === undefined ? {} : { effort }),
    ...(prompt === undefined ? {} : { prompt }),
    tools: { questions: settings.questions, ownSubagents: keepsOwnSubagents(settings.subagents) },
    // A harness that cannot resume by id is never asked to (the session list has none of its).
    ...(resumeSessionId === undefined || implementation.resume !== "by-id" ? {} : { resumeSessionId }),
    ...(newSession === undefined ? {} : { newSession }),
  });
  return [...warnings, command].join(" ");
};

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
 * stands in the way. Only a harness whose Corvi extension is linked globally depends on a link; the
 * others load Corvi's extension from the running checkout in every pane. */
const reporterProblem = (
  harness: HarnessImplementation,
  dirs: ExtensionDirs,
): Effect.Effect<string | undefined> => {
  const extension = harness.globalExtension;
  if (extension === undefined) return Effect.succeed(undefined);
  return Effect.map(inspectGlobalExtension(extension, dirs), (inspection) => {
    const problem = describeExtensionProblem(extension, inspection);
    return problem === undefined
      ? undefined
      : `an agent on ${harness.id} here would never tell Corvi whether it is working: ${problem}`;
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
  openHarnessWindowIn(changeScope(change), input, open, start);

/** The same, for whoever's window it is. */
export const openHarnessWindowIn = (
  scope: PaneScope,
  input: OpenHarnessWindowDto,
  open: OpenHarnessWindow = newWindowRunningAsync,
  start: HarnessWindowStart = USER_OPENED,
): Effect.Effect<{ readonly window: string }, BadRequestError> =>
  Effect.gen(function* () {
    const { owner, root } = scope;
    const discovery = yield* scope.discovery;
    const byKey = resolveHarnessProfileByKey(discovery, input.harnessProfile);
    const resolved = Result.isSuccess(byKey) ? byKey : resolveHarnessProfile(discovery, input.harnessProfile);
    if (Result.isFailure(resolved)) {
      return yield* badHarness(
        `harness profile "${input.harnessProfile}": ${describeHarnessProfileError(resolved.failure)}`,
      );
    }
    const harnessProfile = resolved.success;
    yield* refuseDisabled(harnessProfile.harness, currentAvailabilityInputs(scope.workspace));
    const implementation = implementationOf(harnessProfile.harness);
    if (input.resume !== undefined) {
      // A session is resumed by its own harness, in the directory it ran in: the change's.
      if (input.resume.harness !== harnessProfile.harness) {
        return yield* badHarness(
          `a ${input.resume.harness} session cannot be resumed by harness profile "${harnessProfile.label}" (${harnessProfile.harness})`,
        );
      }
      // A harness that cannot resume a session by its id would open a fresh one under that id.
      if (implementation.resume !== "by-id") {
        return yield* badHarness(`${implementation.label} cannot resume a session by its id`);
      }
      // The change's directory as configured, and as the OS reports it: a harness records the path
      // its process saw.
      const real = yield* Effect.promise(() => realpath(root).catch(() => root));
      // Normalized first: `..` must not walk out of the change behind a prefix that looks inside it.
      const directory =
        input.directory === undefined || !isAbsolute(input.directory) ? undefined : resolve(input.directory);
      if (directory === undefined || ![root, real].some((base) => isWithin(base, directory))) {
        return yield* badHarness(
          `a resumed session opens in the directory it ran in, inside the ${owner.role === "project" ? "project" : "change"}`,
        );
      }
    }
    if (start.reporterDirs !== undefined) {
      const problem = yield* reporterProblem(implementation, start.reporterDirs);
      if (problem !== undefined) return yield* badHarness(problem);
    }
    const launch = yield* generatedFor(scope.subject, harnessProfile, {});
    // `change` and `current` are selector sentinels, never paths: with no current pane both mean
    // the change root. A literal relative path must never become a pty's cwd.
    // `current` is the active pane's directory, exactly as the shell route resolves it; `change`
    // (and an absent value) is the change root. `envDir` is always the root.
    const directory =
      input.directory === "current"
        ? yield* Effect.promise(() => currentPaneDirectory(owner, root))
        : input.directory === undefined || input.directory === "change"
          ? root
          : resolve(input.directory);
    const settings = yield* scope.settings;
    const newSession =
      implementation.newSessionId !== undefined && start.prompt !== undefined && input.resume === undefined
        ? {
            id: implementation.newSessionId(),
            extensionInstalled: yield* extensionInstalled(
              implementation,
              start.reporterDirs ?? runtimeAgentExtensions()?.dirs,
            ),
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
    yield* trustUnder(implementation, scope.trusted, directory, launch.env);
    const window = yield* Effect.tryPromise({
      try: () =>
        open(owner, directory, command, {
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
