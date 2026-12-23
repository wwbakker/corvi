/** Built images go by themselves, a week after they were last of use. A runtime does not say when an
 * image was last used, so each look writes down since when one is of no use; one that is used again
 * starts over. Nothing starts a worker for it: with none running, the next look is soon enough. */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { Clock, Effect, Schedule } from "effect";

import { stateDir } from "@corvi/configuration/node";
import type { BuiltImageDto } from "@corvi/contracts/runners";

import { writeAtomic } from "../../capabilities/files.ts";
import { builtImages, isUnused, removeImages } from "./images.ts";

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

/** By tag, since when an image is of no use, in milliseconds. */
type UnusedSince = Readonly<Record<string, number>>;

const file = (): string => join(stateDir(), "unused-images.json");

const readSince = async (): Promise<UnusedSince> => {
  try {
    const read: unknown = JSON.parse(await readFile(file(), "utf8"));
    if (typeof read !== "object" || read === null || Array.isArray(read)) return {};
    return Object.fromEntries(
      Object.entries(read).filter((entry): entry is [string, number] => typeof entry[1] === "number"),
    );
  } catch {
    // Not there yet, or not to be read: every image's week starts now.
    return {};
  }
};

/** What is known after a look at the images, and which of them have been of no use for a week. */
export const lookAt = (
  images: readonly BuiltImageDto[],
  before: UnusedSince,
  now: number,
): { readonly since: UnusedSince; readonly due: readonly string[] } => {
  const since = Object.fromEntries(
    images.filter(isUnused).map(({ tag }) => [tag, Math.min(before[tag] ?? now, now)]),
  );
  return { since, due: Object.keys(since).filter((tag) => now - since[tag]! >= WEEK_MS) };
};

export const removeOldImages: Effect.Effect<void> = Effect.gen(function* () {
  const now = yield* Clock.currentTimeMillis;
  const listed = yield* builtImages();
  if (listed.problem !== undefined) return;
  const { since, due } = lookAt(listed.images, yield* Effect.promise(readSince), now);
  const { removed, failed } = yield* removeImages(due);
  for (const { tag, reason } of failed) console.error(`the image ${tag} could not be removed: ${reason}`);
  const left = Object.fromEntries(Object.entries(since).filter(([tag]) => !removed.includes(tag)));
  yield* Effect.tryPromise(() => writeAtomic(file(), `${JSON.stringify(left, null, 2)}\n`)).pipe(
    Effect.catch((error) =>
      Effect.sync(() => console.error(`${file()} could not be written: ${String(error.cause)}`)),
    ),
  );
});

/** Not at the start, which has enough to do. */
export const imageCleanupLoop: Effect.Effect<void> = removeOldImages.pipe(
  Effect.repeat(Schedule.spaced("6 hours")),
  Effect.delay("10 minutes"),
  Effect.asVoid,
);
