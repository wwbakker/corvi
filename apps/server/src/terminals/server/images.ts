/** The images this machine's worker built for container profiles' Containerfiles, with the profile
 * files that build each now, and removing the ones nothing needs.
 *
 * A body is built under a tag of its text (`imageTagOf`), so an edited profile leaves its old image
 * behind. "Unused" is a fact, not a setting: no profile file of the built-ins, of a local workspace
 * or of an open change's checkouts builds it, and no container was made from it. Removing one costs
 * a build the next time that text is asked for. */
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { Effect } from "effect";

import type { BuiltImageDto, BuiltImagesDto, RemovedImagesDto } from "@corvi/contracts/runners";
import { BadRequestError } from "@corvi/contracts/errors";
import { LOCAL_WORKER } from "@corvi/contracts/runners";
import { stateDir } from "@corvi/configuration/node";
import { workerClient, workerRunning } from "@corvi/terminals/node/workers";
import { imageTagOf } from "@corvi/workers/node/containers";
import { HostRefusal } from "@corvi/workers/node/host-client";
import type { EnvironmentImage } from "@corvi/workers/protocol";

import { builtinRoots, configSourcesFor, workspaceConfigSources } from "../../capabilities/configFiles.ts";
import { listChanges } from "../../change/server/store.ts";
import { workspaceOf, workspaces } from "../../workspace/server/workspaces.ts";
import { programVersion } from "../../harnesses/server/versions.ts";
import { buildTextOf, containerProfilesIn, versionsFor } from "./containerProfiles.ts";

type Builders = ReadonlyMap<string, readonly { readonly key: string; readonly label: string }[]>;

/** Which profile files build which tag now: every body profile of every source this server reads
 * profiles from, with the versions of the agent programs its workspace has. A file two sources
 * share (a built-in, seen from each workspace) is named once for each image it builds. */
const buildersNow = (): Effect.Effect<Builders> =>
  Effect.gen(function* () {
    const local = workspaces().filter((one) => one.remote === undefined);
    const sources = [
      // Each workspace's sources have the built-ins, with its own harnesses: on their own they would
      // name an image that no workspace builds.
      ...(local.length > 0
        ? local.map((one) => ({ workspace: one, files: workspaceConfigSources(one) }))
        : [
            {
              workspace: undefined,
              files: { roots: builtinRoots(), bases: { workspaces: [], repositories: [] } },
            },
          ]),
      ...(yield* Effect.forEach(
        (yield* listChanges()).filter((change) => change.completedAt === undefined),
        (change) =>
          Effect.map(configSourcesFor(change), (files) => ({ workspace: workspaceOf(change), files })),
      )),
    ];
    // Each program is asked once for the whole list, however many workspaces have it.
    const asked = new Map<string, string | undefined>();
    const versionOnce = (path: string): Effect.Effect<string | undefined> =>
      asked.has(path)
        ? Effect.succeed(asked.get(path))
        : Effect.tap(programVersion(path), (version) => Effect.sync(() => asked.set(path, version)));
    const builders = new Map<string, { key: string; label: string }[]>();
    for (const source of sources) {
      for (const entry of (yield* containerProfilesIn(source.files)).parsed) {
        const text = buildTextOf(entry, yield* versionsFor(entry, source.workspace, versionOnce));
        if (text === undefined) continue;
        const tag = imageTagOf(text);
        const named = builders.get(tag) ?? [];
        // Two workspaces' files share a key: each label is named once.
        if (!named.some((one) => one.key === entry.key && one.label === entry.value.label))
          named.push({ key: entry.key, label: entry.value.label });
        builders.set(tag, named);
      }
    }
    return builders;
  });

const withBuilders = (images: readonly EnvironmentImage[], builders: Builders): readonly BuiltImageDto[] =>
  images.map((image) => ({ ...image, profiles: [...(builders.get(image.tag) ?? [])] }));

const unused = (image: BuiltImageDto): boolean => !image.inUse && image.profiles.length === 0;

/** What a person reads of a failure: a host's refusal in its own words, without the request's name. */
const messageOf = (error: unknown): string =>
  error instanceof HostRefusal ? error.reason : error instanceof Error ? error.message : String(error);

const WORKER_STOPPED = "The local worker has not started yet, so it has not been asked.";

/** The images the local worker lists, or why it cannot. Asking starts the worker. */
const workerImages = Effect.tryPromise(async () => (await workerClient(LOCAL_WORKER)).images()).pipe(
  Effect.map((images) => ({ images })),
  Effect.catch((error) =>
    Effect.succeed({ images: [], problem: `It cannot list them: ${messageOf(error.cause)}` }),
  ),
);

/** The local worker's built images. A read starts nothing: a worker that is not running is said
 * to be stopped, unless the caller asks to `start` it (a person's click, not a page's load). */
export const builtImages = (options: { readonly start?: boolean } = {}): Effect.Effect<BuiltImagesDto> =>
  Effect.gen(function* () {
    if (options.start !== true && !workerRunning(LOCAL_WORKER))
      return {
        images: [],
        problem: WORKER_STOPPED,
        stopped: true,
      };
    const listed = yield* workerImages;
    if ("problem" in listed) return listed;
    return { images: withBuilders(listed.images, yield* buildersNow()) };
  });

/** Remove every unused image. */
export const removeUnusedImages = (): Effect.Effect<RemovedImagesDto> =>
  Effect.flatMap(builtImages(), ({ images }) =>
    removeImages(images.filter(unused).map((image) => image.tag)),
  );

/** Remove one image, also one a profile builds: the next container of that profile builds it again
 * from the start, which is how an install that failed is tried again. Refused for an image a
 * container was made from. */
export const removeImage = (tag: string): Effect.Effect<RemovedImagesDto, BadRequestError> =>
  Effect.gen(function* () {
    if (!workerRunning(LOCAL_WORKER)) return yield* new BadRequestError({ message: WORKER_STOPPED });
    const listed = yield* workerImages;
    if ("problem" in listed) return yield* new BadRequestError({ message: listed.problem });
    const image = listed.images.find((one) => one.tag === tag);
    if (image === undefined)
      return yield* new BadRequestError({ message: `There is no built image ${tag}.` });
    if (image.inUse)
      return yield* new BadRequestError({
        message: `A container was made from ${tag}: close its sessions first.`,
      });
    return yield* removeImages([tag]);
  });

/** Remove these images, each with the folder its Containerfile was written in. */
const removeImages = (tags: readonly string[]): Effect.Effect<RemovedImagesDto> =>
  Effect.gen(function* () {
    if (tags.length === 0) return { removed: [], failed: [] };
    const result = yield* Effect.tryPromise(async () =>
      (await workerClient(LOCAL_WORKER)).removeImages(tags),
    ).pipe(
      Effect.catch((error) =>
        Effect.succeed({
          removed: [] as readonly string[],
          failed: tags.map((tag) => ({ tag, reason: messageOf(error.cause) })),
        }),
      ),
    );
    // The folder is named by the same hash as the tag: written again when that text is built again.
    for (const tag of result.removed) {
      const hash = tag.slice(tag.indexOf(":") + 1);
      if (!/^[0-9a-f]{16}$/.test(hash)) continue;
      yield* Effect.promise(() =>
        rm(join(stateDir(), "container-builds", hash), { recursive: true, force: true }),
      );
    }
    return { removed: [...result.removed], failed: [...result.failed] };
  });
