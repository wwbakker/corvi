/** The container profiles a change's sessions can run in: the `.container.md` files of its sources
 * (built-in, its workspace, its checkouts), read fresh, and the one a target names.
 *
 * Resolution is the reference rules of every typed file (`@corvi/terminals/container-profiles`); a
 * reference that names no usable file is refused by name, never answered with another profile. */
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { Effect } from "effect";

import type { Change } from "@corvi/changes/record";
import { stateDir } from "@corvi/configuration/node";
import {
  DEFAULT_CONTAINER_PROFILE,
  type ContainerProfileChoiceDto,
  type RunnerTargetDto,
} from "@corvi/contracts/runners";
import {
  choiceReference,
  mergeContainerProfileFiles,
  resolveContainerProfile,
  type ContainerProfileDiscovery,
  type DiscoveredContainerProfile,
} from "@corvi/terminals/container-profiles";
import {
  builtinRoots,
  configSourcesFor,
  discoveryInputOf,
  typedFiles,
  workspaceConfigSources,
  type ConfigSources,
} from "../../capabilities/configFiles.ts";
import { workspaceOf, workspaces } from "../../workspace/server/workspaces.ts";

/** Every container profile file the sources hold, merged: one that cannot be read is skipped with
 * that reason, so a target that names it says so. */
export const containerProfilesIn = (sources: ConfigSources): Effect.Effect<ContainerProfileDiscovery> =>
  Effect.map(typedFiles(sources, "container"), (files) =>
    mergeContainerProfileFiles(files.map((file) => ({ ...discoveryInputOf(file), path: file.path }))),
  );

/** The profiles a change's sessions can be given. */
export const containerProfilesOfChange = (change: Change): Effect.Effect<ContainerProfileDiscovery> =>
  Effect.flatMap(configSourcesFor(change), containerProfilesIn);

/** The profile a target asks for (the built-in `default` when it names none), or why none can be
 * used. */
export const profileForTarget = (
  discovery: ContainerProfileDiscovery,
  target: Pick<RunnerTargetDto, "container">,
): ReturnType<typeof resolveContainerProfile> =>
  resolveContainerProfile(discovery, target.container ?? DEFAULT_CONTAINER_PROFILE);

/** What a picker offers: every profile in effect that is turned on, by label. */
export const containerProfileChoices = (
  discovery: ContainerProfileDiscovery,
): readonly ContainerProfileChoiceDto[] =>
  discovery.entries
    .filter((entry) => entry.value.enabled)
    .map((entry) => ({
      reference: choiceReference(discovery, entry),
      key: entry.key,
      label: entry.value.label,
      source: entry.file.source,
      ...(entry.file.originLabel === undefined && entry.file.origin === undefined
        ? {}
        : { sourceLabel: entry.file.originLabel ?? entry.file.origin ?? "" }),
    }));

/** What a scope's settings picker offers: a workspace's own profiles, or at the global level (whose
 * reference each workspace resolves for itself) the built-ins and then every workspace's, each name
 * once. A remote workspace's files are on its own server: this one offers the built-ins for it. */
export const settingsContainerProfileChoices = (
  workspace: string | undefined,
): Effect.Effect<readonly ContainerProfileChoiceDto[]> =>
  Effect.gen(function* () {
    const local = workspaces().filter((one) => one.remote === undefined);
    const scope = workspace === undefined ? local : local.filter((one) => one.id === workspace);
    const seen = new Map<string, ContainerProfileChoiceDto>();
    if (workspace === undefined || scope.length === 0) {
      const shipped = yield* containerProfilesIn({
        roots: builtinRoots(),
        bases: { workspaces: [], repositories: [] },
      });
      for (const choice of containerProfileChoices(shipped)) seen.set(choice.reference, choice);
    }
    for (const one of scope) {
      const discovery = yield* containerProfilesIn(workspaceConfigSources(one));
      for (const choice of containerProfileChoices(discovery)) {
        // Each name once, and each file once: a built-in a workspace names by its key is the same one.
        const listed = [...seen.values()].some((one) => one.key === choice.key && one.source === "builtin");
        if (!seen.has(choice.reference) && !listed) seen.set(choice.reference, choice);
      }
    }
    return [...seen.values()];
  });

/** The profiles of the workspace a change belongs to, or of the default one for a session that is
 * nobody's change. */
export const containerProfilesFor = (change: Change | null): Effect.Effect<ContainerProfileDiscovery> =>
  change === null
    ? containerProfilesIn(workspaceConfigSources(workspaceOf({})))
    : containerProfilesOfChange(change);

/** What a profile's body is built from: a Containerfile of its own content, content-addressed and
 * written once (the worker tags the image by the same content), built in the profile file's own
 * folder, so `COPY` reads what lies beside the file. */
export const buildOf = (
  profile: DiscoveredContainerProfile,
): { readonly containerfile: string; readonly context?: string } | undefined => {
  if (!("containerfile" in profile.value.from)) return undefined;
  const text = `${profile.value.from.containerfile}\n`;
  const dir = join(
    stateDir(),
    "container-builds",
    createHash("sha256").update(text).digest("hex").slice(0, 16),
  );
  const file = join(dir, "Containerfile");
  if (!existsSync(file)) {
    // Written beside and renamed: a session starting at the same moment reads the whole file or
    // none of it.
    mkdirSync(dir, { recursive: true });
    const partial = `${file}.${process.pid}.${randomUUID()}`;
    writeFileSync(partial, text);
    renameSync(partial, file);
  }
  return profile.file.path === undefined
    ? { containerfile: file }
    : { containerfile: file, context: dirname(profile.file.path) };
};
