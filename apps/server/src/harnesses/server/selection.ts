/** Which harness profile a change's panes use: discovery, the settings-chain defaults, and the
 * change's own selectors.
 *
 * Precedence, from the plan:
 *
 * - user panes: the change's `userHarnessProfile` → its workspace default → the global default →
 *   the default harness's profile;
 * - subagents: the record's pin → the profile's `basedOnHarnessProfile` → the change's
 *   `subagentHarnessProfile` → the settings default → the profile of the profile's `harness`.
 *
 * A harness's own profile is the workspace's copy of its built-in when there is one that works
 * (`programProfileKey`), else the built-in. A stored `builtin:` key always names the built-in.
 *
 * A profile's `harness:` names the program, never a profile. When the ambient default runs a
 * different program than the profile asks for, that program's own profile answers
 * instead of failing: a template that says `harness: opencode` wants opencode, not an error about
 * the person's default.
 *
 * Stored values are discovery keys. A `basedOnHarnessProfile` may be an id or a key.
 */
import { Effect, Result } from "effect";

import {
  describeHarnessProfileError,
  resolveHarnessProfile,
  resolveHarnessProfileByKey,
  type DiscoveredHarnessProfile,
  type HarnessProfileDiscovery,
  type HarnessProfileResolutionError,
  type ResolvedHarnessProfile,
} from "@corvi/agents/harness-profile-discovery";
import { harnessProfileScopeRoot, type HarnessProfileScopeRoots } from "@corvi/agents/environment-generation";
import { mergeHarnessProfileFiles } from "@corvi/agents/harness-profile-discovery";
import { harnessProfileFieldsOf, type SubagentProfile } from "@corvi/agents/subagent-profile";
import type { Harness, HarnessProfileSelectionDto } from "@corvi/contracts/harness-profiles";
import type { SubagentRecord } from "@corvi/agents/instance";
import type { Change } from "@corvi/changes/record";
import { keyOf, type ReferenceViewer } from "@corvi/markdown/scoped";
import { HARNESSES } from "../registry.ts";
import { configSourcesFor, discoveryInputs, type ConfigSources } from "../../capabilities/configFiles.ts";
import { settingsOf, workspaceOf, type Workspace } from "../../workspace/server/index.ts";
import { currentAvailabilityInputs, defaultHarness } from "./availability.ts";

/** The profile a program runs when no profile is named: the workspace's file that hides the
 * program's built-in, when it is on, resolves and still runs that program; else the built-in. */
export const programProfileKey = (discovery: HarnessProfileDiscovery, harness: Harness): string => {
  const copy = discovery.all.find((profile) => profile.source === "workspace" && profile.id === harness);
  if (copy?.harnessProfile.enabled !== true) return keyOf("builtin", undefined, harness);
  const resolved = resolveHarnessProfileByKey(discovery, copy.key);
  return Result.isSuccess(resolved) && resolved.success.harness === harness
    ? copy.key
    : keyOf("builtin", undefined, harness);
};

/** The harness profile a workspace's panes start when nothing else says: the default harness's own
 * (`programProfileKey`), or, when that harness cannot run here, the first one's that can (`note`
 * says so). */
export const defaultHarnessProfile = (
  discovery: HarnessProfileDiscovery,
  workspace: Workspace,
): { readonly key: string; readonly harness: string; readonly note?: string } => {
  const { harness, note } = defaultHarness(currentAvailabilityInputs(workspace));
  return {
    key: programProfileKey(discovery, harness.id),
    harness: harness.id,
    ...(note === undefined ? {} : { note }),
  };
};

/** Whether a profile is a built-in that a workspace's file hides. Only a workspace's can: a
 * repository's file of a built-in's name is refused. */
export const isHiddenBuiltin = (
  discovery: HarnessProfileDiscovery,
  profile: DiscoveredHarnessProfile,
): boolean => profile.source === "builtin" && !discovery.profiles.includes(profile);

/** The profiles a list offers: those in effect, and the built-ins a workspace's copy hides, marked,
 * since a stored `builtin:` choice still names one. */
export const listedHarnessProfiles = (
  discovery: HarnessProfileDiscovery,
): readonly { readonly found: DiscoveredHarnessProfile; readonly hidden: boolean }[] =>
  discovery.all
    .map((found) => ({ found, hidden: isHiddenBuiltin(discovery, found) }))
    .filter(({ found, hidden }) => hidden || discovery.profiles.includes(found));

export type HarnessProfileKind = "user" | "subagents";

/** Where the chosen harness profile came from: the profile's own base, the change's selector, or
 * the settings chain. The card and the CLI show it, so a pane never has to be guessed at. */
export type HarnessProfileSource = "profile" | "change" | "default";

export const harnessProfileRootsFor = (change: Change): Effect.Effect<ConfigSources> =>
  configSourcesFor(change);

/** The harness profiles some sources hold: the built-ins, read in place, and every `.harness.md`. */
export const discoverHarnessProfilesIn = (sources: ConfigSources): Effect.Effect<HarnessProfileDiscovery> =>
  Effect.map(discoveryInputs(sources, "harness"), (files) =>
    mergeHarnessProfileFiles(files, HARNESSES.catalog),
  );

export const harnessProfileDiscoveryFor = (change: Change): Effect.Effect<HarnessProfileDiscovery> =>
  Effect.flatMap(harnessProfileRootsFor(change), discoverHarnessProfilesIn);

/** The roots relative include/exclude paths resolve against, for this change. */
export const harnessProfileScopeRootsFor = (change: Change): Effect.Effect<HarnessProfileScopeRoots> =>
  Effect.map(harnessProfileRootsFor(change), (roots) => roots.bases);

export const harnessProfileScopeBaseFor = (
  change: Change,
  profile: Pick<ResolvedHarnessProfile, "source" | "origin">,
): Effect.Effect<string | undefined> =>
  Effect.map(harnessProfileScopeRootsFor(change), (roots) => harnessProfileScopeRoot(profile, roots));

/** The defaults exactly as the settings chain stores them: absent means "not configured". */
export const configuredHarnessProfileDefaults = (
  change: Change,
): {
  readonly user?: string;
  readonly subagents?: string;
} => {
  const defaults = settingsOf(workspaceOf(change)).harnessProfileDefaults ?? {};
  return {
    ...(defaults.user === undefined ? {} : { user: defaults.user }),
    ...(defaults.subagents === undefined ? {} : { subagents: defaults.subagents }),
  };
};

/** The defaults in effect: the configured values, or the unconfigured one (`defaultHarnessProfile`),
 * each with its note when it is that one and not the default harness's. */
export const harnessProfileDefaultsFor = (
  change: Change,
  discovery: HarnessProfileDiscovery,
): {
  readonly user: string;
  readonly subagents: string;
  readonly userNote?: string;
  readonly subagentNote?: string;
} => {
  const defaults = configuredHarnessProfileDefaults(change);
  const fallback = defaultHarnessProfile(discovery, workspaceOf(change));
  return {
    user: defaults.user ?? fallback.key,
    subagents: defaults.subagents ?? fallback.key,
    ...(defaults.user === undefined && fallback.note !== undefined ? { userNote: fallback.note } : {}),
    ...(defaults.subagents === undefined && fallback.note !== undefined
      ? { subagentNote: fallback.note }
      : {}),
  };
};

export const harnessProfileSelectionFor = (
  change: Change,
  discovery: HarnessProfileDiscovery,
): HarnessProfileSelectionDto => {
  const defaults = harnessProfileDefaultsFor(change, discovery);
  return {
    ...(change.userHarnessProfile === undefined ? {} : { userHarnessProfile: change.userHarnessProfile }),
    ...(change.subagentHarnessProfile === undefined
      ? {}
      : { subagentHarnessProfile: change.subagentHarnessProfile }),
    userDefault: defaults.user,
    subagentDefault: defaults.subagents,
    ...(defaults.userNote === undefined ? {} : { userDefaultNote: defaults.userNote }),
    ...(defaults.subagentNote === undefined ? {} : { subagentDefaultNote: defaults.subagentNote }),
  };
};

/** The key a pane of this kind starts: the change's selector, else the default. */
export const selectedHarnessProfileKey = (
  change: Change,
  discovery: HarnessProfileDiscovery,
  kind: HarnessProfileKind,
): string => {
  const defaults = harnessProfileDefaultsFor(change, discovery);
  return kind === "user"
    ? (change.userHarnessProfile ?? defaults.user)
    : (change.subagentHarnessProfile ?? defaults.subagents);
};

/** A pane's chosen harness profile: the key it selected, and what that key resolves to. The key
 * is answered even when resolution fails, so the refusal names the file the person chose. */
export type PaneHarnessProfileSelection = {
  readonly key: string;
  readonly resolved: Result.Result<ResolvedHarnessProfile, HarnessProfileResolutionError>;
};

/** The harness profile a pane of this kind starts: the change's selector, else the default. */
export const resolvePaneHarnessProfile = (
  change: Change,
  discovery: HarnessProfileDiscovery,
  kind: HarnessProfileKind,
): PaneHarnessProfileSelection => {
  const key = selectedHarnessProfileKey(change, discovery, kind);
  return { key, resolved: resolveHarnessProfileByKey(discovery, key) };
};

/** A subagent's harness profile, and why it is that one. */
export type SubagentHarnessProfileDecision = {
  readonly resolved: ResolvedHarnessProfile;
  readonly source: HarnessProfileSource;
  /** Why the program's own profile answered instead of the ambient default, when it did. */
  readonly note?: string;
};

/** The program's own profile, for a profile that names one, or the failure that sent us there. */
const programFallback = (
  discovery: HarnessProfileDiscovery,
  harness: Harness,
  overlay: ReturnType<typeof harnessProfileFieldsOf> | undefined,
  original: HarnessProfileResolutionError,
): Result.Result<ResolvedHarnessProfile, HarnessProfileResolutionError> => {
  const fallback = resolveHarnessProfileByKey(discovery, programProfileKey(discovery, harness), overlay);
  return Result.isFailure(fallback) ? Result.fail(original) : fallback;
};

/**
 * Resolve the harness profile a subagent runs in, from what is known at creation and at reopen.
 *
 * - the record's pin wins, and its provenance is reported as stored;
 * - otherwise the profile's own base, then the change's selector, then the settings default;
 * - a default that runs a different program than the profile asks for is replaced by that
 *   program's own profile, with a note;
 * - a profile whose file is gone falls back to the record's program.
 */
export const resolveSubagentHarnessProfile = (input: {
  readonly change: Change;
  readonly discovery: HarnessProfileDiscovery;
  /** The discovered profile, when its file is still there. */
  readonly profile?: SubagentProfile;
  /** Where that profile's file is: its `basedOnHarnessProfile` is read from there. */
  readonly profileFile?: ReferenceViewer;
  /** The record, on a reopen: its pin, the provenance stored with it, and its program. */
  readonly record?: Pick<SubagentRecord, "harnessProfileKey" | "harnessProfileFrom" | "harness">;
  /** The fields the profile overlays on the chosen harness profile. */
  readonly overlay?: ReturnType<typeof harnessProfileFieldsOf>;
}): Result.Result<SubagentHarnessProfileDecision, HarnessProfileResolutionError> => {
  const { change, discovery, profile, profileFile, record, overlay } = input;
  const pin = record?.harnessProfileKey;
  const pinSource = record?.harnessProfileFrom;
  const program = record?.harness;
  if (pin !== undefined) {
    const resolved = resolveHarnessProfileByKey(discovery, pin, overlay);
    return Result.isFailure(resolved)
      ? Result.fail(resolved.failure)
      : Result.succeed({ resolved: resolved.success, source: pinSource ?? "profile" });
  }

  if (profile?.basedOnHarnessProfile !== undefined) {
    const resolved = resolveHarnessProfile(discovery, profile.basedOnHarnessProfile, overlay, profileFile);
    return Result.isFailure(resolved)
      ? Result.fail(resolved.failure)
      : Result.succeed({ resolved: resolved.success, source: "profile" });
  }

  if (change.subagentHarnessProfile !== undefined) {
    const resolved = resolveHarnessProfileByKey(discovery, change.subagentHarnessProfile, overlay);
    return Result.isFailure(resolved)
      ? Result.fail(resolved.failure)
      : Result.succeed({ resolved: resolved.success, source: "change" });
  }

  const configured = configuredHarnessProfileDefaults(change).subagents;
  const wanted = profile?.harness ?? program;
  if (configured !== undefined) {
    const resolved = resolveHarnessProfileByKey(discovery, configured, overlay);
    if (Result.isSuccess(resolved)) {
      // A chain that cannot take the profile's program is the default's business, not the
      // profile's: answer with the program's own.
      return Result.succeed({ resolved: resolved.success, source: "default" });
    }
    if (wanted !== undefined && resolved.failure.kind === "harness-switch") {
      return Result.map(programFallback(discovery, wanted, overlay, resolved.failure), (fallback) => ({
        resolved: fallback,
        source: "default" as const,
        note: `default harness profile "${configured}" runs a different harness; "${fallback.key}" answers instead`,
      }));
    }
    return Result.fail(resolved.failure);
  }

  // Nothing configured: the default harness's own profile, unless the profile names another program.
  const unconfigured = defaultHarnessProfile(discovery, workspaceOf(change));
  // A program this Corvi does not have is reported as that, with the hint that `harness:` names a
  // program, not as a missing built-in profile.
  if (wanted !== undefined && !discovery.harnesses.support.has(wanted)) {
    return Result.fail({ kind: "unknown-harness", harness: wanted, chain: [] });
  }
  if (wanted !== undefined && wanted !== unconfigured.harness) {
    const own = programProfileKey(discovery, wanted);
    return Result.map(
      programFallback(discovery, wanted, overlay, {
        kind: "unknown-harness-profile",
        id: own,
        chain: [own],
      }),
      (fallback) => ({
        resolved: fallback,
        source: "default" as const,
        note: `no subagent default is configured; "${own}" answers instead`,
      }),
    );
  }
  const fallback = resolveHarnessProfileByKey(discovery, unconfigured.key, overlay);
  return Result.map(fallback, (resolved) => ({
    resolved,
    source: "default" as const,
    ...(unconfigured.note === undefined ? {} : { note: unconfigured.note }),
  }));
};

export const harnessProfileErrorText = (error: HarnessProfileResolutionError): string =>
  describeHarnessProfileError(error);
