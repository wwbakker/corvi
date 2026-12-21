/** A container profile's variables are where a workspace puts what its containers need to log in
 * somewhere (an API key), so their values are secrets in the config file, and the settings page
 * is one of the read surfaces for that file: this is where each value is replaced by the mask, and
 * where a save that hands the mask back keeps what is stored.
 *
 * Every value is masked, not only ones that look like a credential: which variable holds one is
 * not something Corvi can know. The names stay readable, so the page can show what a profile sets.
 * The rules are the remote tokens' (`./remoteSecrets.ts`): a mask keeps what is stored, a mask with
 * nothing behind it is dropped rather than becoming the value, and anything else is the page's own.
 */
import type { ContainerProfilesDto } from "@corvi/contracts/runners";

import { MASK } from "./secrets.ts";

/** Anything that may hold container profiles: a scope's settings, at the global level or inside a
 * workspace. */
type WithContainers = {
  readonly containers?: ContainerProfilesDto | undefined;
  readonly workspaces?:
    | readonly ({ readonly id: string; readonly settings?: WithScopeContainers | undefined } | undefined)[]
    | undefined;
};
type WithScopeContainers = { readonly containers?: ContainerProfilesDto | undefined };

const mapValues = <V>(
  record: Readonly<Record<string, V>>,
  each: (value: V, key: string) => V,
): Record<string, V> =>
  Object.fromEntries(Object.entries(record).map(([key, value]) => [key, each(value, key)]));

const redactProfiles = (profiles: ContainerProfilesDto): ContainerProfilesDto =>
  mapValues(profiles, (profile) =>
    profile.env === undefined ? profile : { ...profile, env: mapValues(profile.env, () => MASK) },
  );

const redactScope = <S extends WithScopeContainers>(scope: S): S =>
  scope.containers === undefined ? scope : { ...scope, containers: redactProfiles(scope.containers) };

/** The config as the page may see it: every container profile's variables masked, at both scopes. */
export const redactContainerSecrets = <T extends WithContainers>(value: T): T => ({
  ...redactScope(value),
  ...(value.workspaces === undefined
    ? {}
    : {
        workspaces: value.workspaces.map((workspace) =>
          workspace?.settings === undefined
            ? workspace
            : { ...workspace, settings: redactScope(workspace.settings) },
        ),
      }),
});

const keepProfiles = (
  next: ContainerProfilesDto,
  stored: ContainerProfilesDto | undefined,
): ContainerProfilesDto =>
  mapValues(next, (profile, name) => {
    if (profile.env === undefined) return profile;
    const before = stored?.[name]?.env ?? {};
    const env: Record<string, string> = {};
    for (const [key, value] of Object.entries(profile.env)) {
      // The mask is the page saying "as it was": the stored value, or nothing when there is none.
      const kept = value === MASK ? before[key] : value;
      if (kept !== undefined) env[key] = kept;
    }
    return { ...profile, env };
  });

const keepScope = <S extends WithScopeContainers>(next: S, stored: WithScopeContainers | undefined): S =>
  next.containers === undefined
    ? next
    : { ...next, containers: keepProfiles(next.containers, stored?.containers) };

/** The config as it must be written: wherever the page handed a mask back, what the file holds
 * for that profile and variable, in the same scope. A variable never crosses to another profile
 * or another workspace. */
export const keepStoredContainerSecrets = <T extends WithContainers>(next: T, stored: WithContainers): T => ({
  ...keepScope(next, stored),
  ...(next.workspaces === undefined
    ? {}
    : {
        workspaces: next.workspaces.map((workspace) =>
          workspace?.settings === undefined
            ? workspace
            : {
                ...workspace,
                settings: keepScope(
                  workspace.settings,
                  stored.workspaces?.find((candidate) => candidate?.id === workspace.id)?.settings,
                ),
              },
        ),
      }),
});
