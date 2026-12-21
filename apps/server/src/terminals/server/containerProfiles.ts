/** The container profiles a change's sessions can run in: the `.container.md` files of its sources
 * (built-in, its workspace, its checkouts), read fresh, and the one a target names.
 *
 * Resolution is the reference rules of every typed file (`@corvi/terminals/container-profiles`); a
 * reference that names no usable file is refused by name, never answered with another profile. */
import { createHash, randomUUID } from "node:crypto";
import {
  type Dirent,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { Effect } from "effect";

import type { Change } from "@corvi/changes/record";
import { BadRequestError } from "@corvi/contracts/errors";
import { stateDir } from "@corvi/configuration/node";
import {
  DEFAULT_CONTAINER_PROFILE,
  type ContainerProfileChoiceDto,
  replacesContainer,
  type RunnerTargetDto,
} from "@corvi/contracts/runners";
import {
  asksHarnessVersions,
  choiceReference,
  namesOf,
  mergeContainerProfileFiles,
  resolveContainerProfile,
  withHarnessVersions,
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
import { currentAvailabilityInputs } from "../../harnesses/server/availability.ts";
import { harnessVersions } from "../../harnesses/server/versions.ts";
import type { Workspace } from "../../workspace/server/index.ts";
import { workspaceOf, workspaces } from "../../workspace/server/workspaces.ts";

/** Every container profile file the sources hold, merged: one that cannot be read is skipped with
 * that reason, so a target that names it says so. */
export const containerProfilesIn = (sources: ConfigSources): Effect.Effect<ContainerProfileDiscovery> =>
  Effect.map(typedFiles(sources, "container"), (files) =>
    mergeContainerProfileFiles(files.map(discoveryInputOf)),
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
      names: namesOf(discovery, entry),
      key: entry.key,
      label: entry.value.label,
      source: entry.file.source,
      ...(entry.file.originLabel === undefined && entry.file.origin === undefined
        ? {}
        : { sourceLabel: entry.file.originLabel ?? entry.file.origin ?? "" }),
    }));

/** The container profile a file's own `container:` names, as that file sees it (a repository's file,
 * its own repository's profile first), given as the profile's key: what its window is then asked
 * to run in, so the placement resolves the same file. A reference that names no usable file as
 * that file sees it is refused here, with its reason: resolved again without the viewer, it could
 * name another checkout's file. A caller's target that replaces the file's word (the host, or a
 * profile of its own) leaves it unread: it is not what runs. */
export const containerAsSeenBy = (
  change: Change,
  reference: string,
  viewer: { readonly source: "builtin" | "workspace" | "repository"; readonly origin?: string },
  over?: RunnerTargetDto,
): Effect.Effect<string, BadRequestError> =>
  over !== undefined && replacesContainer(over)
    ? Effect.succeed(reference)
    : Effect.flatMap(containerProfilesOfChange(change), (discovery) => {
        const resolved = resolveContainerProfile(discovery, reference, {
          source: viewer.source,
          ...(viewer.origin === undefined ? {} : { origin: viewer.origin }),
        });
        return "entry" in resolved
          ? Effect.succeed(resolved.entry.key)
          : Effect.fail(new BadRequestError({ message: `Its container: ${resolved.problem}.` }));
      });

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

/** A build that copies nothing from its context reads nothing beside its file. */
const COPIES = /^\s*(COPY|ADD)\s/im;

/** How far the hash of a context looks: a profile's folder is small, and a link or a copied tree
 * must not make every container start slow. */
const CONTEXT_FILES = 2000;
const CONTEXT_DEPTH = 8;

/** What a build reads beside its file, as one hash: every file of the folder, by relative path and
 * bytes, but the profile files (an edit to a neighbour is no edit to this build) and `.git`. */
const contextHashOf = (folder: string): string => {
  const hash = createHash("sha256");
  let seen = 0;
  const walk = (dir: string, relative: string, depth: number): void => {
    if (depth > CONTEXT_DEPTH) return;
    // A folder or file that cannot be read counts by its name alone, as the build would then fail
    // on it; names in code-point order, the same on every machine.
    let names: Dirent[];
    try {
      names = readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
        a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
      );
    } catch {
      hash.update(`${relative}/\0unreadable\0`);
      return;
    }
    for (const entry of names) {
      if (seen >= CONTEXT_FILES) return;
      const path = join(dir, entry.name);
      const name = relative === "" ? entry.name : `${relative}/${entry.name}`;
      if (entry.isDirectory()) {
        if (entry.name !== ".git") walk(path, name, depth + 1);
      } else if (entry.isFile() && !entry.name.endsWith(".container.md")) {
        seen += 1;
        hash.update(`${name}\0`);
        try {
          hash.update(readFileSync(path));
        } catch {
          hash.update("\0unreadable");
        }
        hash.update("\0");
      }
    }
  };
  walk(folder, "", 0);
  return hash.digest("hex").slice(0, 16);
};

/** The versions of the agent programs a profile's image is to have, by harness: this machine's, of
 * the harnesses its workspace has turned on. No program is run for a body that asks for none. */
export const versionsFor = (
  profile: DiscoveredContainerProfile,
  workspace: Workspace | undefined,
  read?: Parameters<typeof harnessVersions>[1],
): ReturnType<typeof harnessVersions> =>
  "containerfile" in profile.value.from && asksHarnessVersions(profile.value.from.containerfile)
    ? harnessVersions(currentAvailabilityInputs(workspace), read)
    : Effect.succeed({});

/** The Containerfile text a profile's body is built as with these `versions` (the worker's image tag
 * is this text's), or undefined for a profile that names an image. */
export const buildTextOf = (
  profile: DiscoveredContainerProfile,
  versions: Readonly<Record<string, string>>,
): string | undefined => {
  if (!("containerfile" in profile.value.from)) return undefined;
  const body = withHarnessVersions(profile.value.from.containerfile, versions);
  const context = profile.file.path === undefined ? undefined : dirname(profile.file.path);
  return context !== undefined && COPIES.test(body)
    ? `${body}\n# context: ${contextHashOf(context)}\n`
    : `${body}\n`;
};

/** What a profile's body is built from: a Containerfile of its own content, content-addressed and
 * written once (the worker tags the image by the same content), built in the profile file's own
 * folder, so `COPY` reads what lies beside the file. A body that copies from there ends with a line
 * naming what it copies from, so a change to a file beside it is another Containerfile: another
 * image, and a build. */
export const buildOf = (
  profile: DiscoveredContainerProfile,
  versions: Readonly<Record<string, string>>,
): { readonly containerfile: string; readonly context?: string } | undefined => {
  const text = buildTextOf(profile, versions);
  if (text === undefined) return undefined;
  const context = profile.file.path === undefined ? undefined : dirname(profile.file.path);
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
  return context === undefined ? { containerfile: file } : { containerfile: file, context };
};
