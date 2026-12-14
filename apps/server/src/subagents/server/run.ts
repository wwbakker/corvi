/** Resolving the profiles a change can run: the roots its files live in, and the one a create
 * names by key.
 *
 * The same scope wiring as actions (`apps/server/src/actions/server/run.ts`): the global and
 * workspace directories beside the config file (so `CORVI_CONFIG` moves both), the repository
 * scope inside each checkout. Discovery is per request — a small directory read — so an edit or a
 * new file needs no restart. */
import { Effect } from "effect";

import {
  findSubagentProfile,
  mergeSubagentProfileFiles,
  type DiscoveredSubagentProfile,
  type SubagentProfileDiscovery,
} from "@corvi/agents/subagent-profile-discovery";
import type { SubagentProfilesResponseDto } from "@corvi/contracts/subagents";
import type { Change } from "@corvi/changes/record";
import { configSourcesFor, discoveryInputs, type ConfigSources } from "../../capabilities/configFiles.ts";

/** The subagent profiles some sources hold: every `.subagent.md`. */
export const discoverSubagentProfilesIn = (sources: ConfigSources): Effect.Effect<SubagentProfileDiscovery> =>
  Effect.map(discoveryInputs(sources, "subagent"), mergeSubagentProfileFiles);

/** The full discovery — runnable profiles and the skipped files with their reasons. */
export const discoveryFor = (change: Change): Effect.Effect<SubagentProfileDiscovery> =>
  Effect.flatMap(configSourcesFor(change), discoverSubagentProfilesIn);

/** A profile turned off (`enabled: false`) is never offered; one that names its phases is offered
 * only in them; one that names none in every phase. */
const offeredIn = (found: DiscoveredSubagentProfile, state: string): boolean =>
  found.profile.enabled &&
  (found.profile.phases === undefined || found.profile.phases.some((phase) => phase === state));

/** The state the change is in, as the phase filter reads it. */
const stateOf = (change: Change): string => change.state ?? "Implementation";

/** Every profile this change may run now, resolved by the pure precedence rules. */
export const listProfilesFor = (change: Change): Effect.Effect<readonly DiscoveredSubagentProfile[]> =>
  Effect.map(discoveryFor(change), (discovery) => {
    const state = stateOf(change);
    return discovery.profiles.filter((found) => offeredIn(found, state));
  });

/** The same answer on the wire, for the CLI: what `subagent create` accepts, keyed as it keys
 * them, plus the files that did not make it and why. */
export const profilesFor = (change: Change): Effect.Effect<SubagentProfilesResponseDto> =>
  Effect.map(discoveryFor(change), (discovery) => ({
    profiles: discovery.profiles
      .filter((found) => offeredIn(found, stateOf(change)))
      .map((found) => ({
        key: found.key,
        id: found.id,
        source: found.source,
        ...(found.sourceLabel === undefined ? {} : { sourceLabel: found.sourceLabel }),
        label: found.profile.label,
        ...(found.profile.harness === undefined ? {} : { harness: found.profile.harness }),
        ...(found.profile.model === undefined ? {} : { model: found.profile.model }),
        ...(found.profile.effort === undefined ? {} : { effort: found.profile.effort }),
        body: found.profile.body,
      })),
    skipped: discovery.skipped.map((file) => ({ key: file.key, reasons: [...file.reasons] })),
  }));

/** What the name a create was given stands for: one profile, or why none can be picked. */
export type NamedProfile = { readonly profile: DiscoveredSubagentProfile } | { readonly problem: string };

/** The profile a create names: by its key, its path, or its bare name while one profile has it. Searched across every phase, so a profile that is not offered right now is
 * named as such rather than reported missing. A shipped profile's old key (`builtin:reviewer`)
 * names its id: the global copy the server made, or a more specific file of that id that shadows
 * it — turned off until the user switches it on. The same id in two repositories is two profiles,
 * so a bare id that fits several is refused with their keys rather than guessed at. A name that
 * fits nothing is refused with the keys this change is offered, which is what `subagent profile
 * list` prints. */
export const profileNamed = (change: Change, name: string): Effect.Effect<NamedProfile> =>
  Effect.map(discoveryFor(change), (discovery): NamedProfile => {
    const match = findSubagentProfile(discovery, name);
    switch (match.kind) {
      case "one":
        return { profile: match.entry };
      case "ambiguous":
        return {
          problem: `"${name}" names several profiles: ${match.entries.map((one) => one.key).join(", ")}. Name one by its path or key`,
        };
      case "none": {
        const offered = discovery.profiles
          .filter((profile) => offeredIn(profile, stateOf(change)))
          .map((profile) => profile.key);
        return {
          problem:
            offered.length === 0
              ? `no such profile: ${name}`
              : `no such profile: ${name}. The profiles here: ${offered.join(", ")}`,
        };
      }
    }
  });

/** Whether a profile is offered in the change's current phase. */
export const profileOfferedIn = (change: Change, profile: DiscoveredSubagentProfile): boolean =>
  offeredIn(profile, stateOf(change));
