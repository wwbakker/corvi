/**
 * Feedback entries on disk: one JSON file per entry, its images in a directory beside it.
 *
 *     <workspaces data>/<workspace>/feedback/<id>.json
 *     <workspaces data>/<workspace>/feedback/<id>/<image>
 *
 * One file per entry, so two agents writing at the same moment never write into one file, and a
 * file that does not parse costs that entry only (it is skipped, not a failed list). The id is
 * minted here and is the only name a request may address an entry by: it is checked against its
 * own shape before it touches a path, as an image name is reduced to one path segment.
 *
 * A change to an entry reads its file and writes it back, serialized in this process by one lock, so
 * a comment made during a save applies after it rather than over it.
 */
import { copyFile, mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { randomInt } from "node:crypto";
import { basename, isAbsolute, join } from "node:path";
import { Effect, Schema, Semaphore } from "effect";
import { checkoutSpecProblem, NEW_CHECKOUT_KIND } from "@corvi/changes/record";
import { workspacesDataDir } from "@corvi/configuration/node";
import type { CheckoutSpecDto } from "@corvi/contracts/api";
import { BadRequestError, ConflictError, InternalError, NotFoundError } from "@corvi/contracts/errors";
import {
  FeedbackEntrySchema,
  type FeedbackCommentDto,
  type FeedbackEntryDto,
  type FeedbackKind,
  type FeedbackMetadataDto,
  type FeedbackPickupDto,
  type FeedbackSource,
  type FeedbackStatus,
  type FeedbackUpdateDto,
} from "@corvi/contracts/feedback";
import { messageOf } from "../../capabilities/effect/support.ts";
import { attachmentName, createFreeFile, streamToFreeFile } from "../../terminals/server/attachments.ts";
import { recordEvent } from "../../event-log/server/record.ts";

/** An entry id: when it was written (sortable) and four random characters. */
const ID_SHAPE = /^\d{8}-\d{6}-[a-z0-9]{4}$/;

/** A workspace id is one path segment. Ids are checked when the config is saved; this is the
 * store's own guard, because a path is built from it. */
const isSegment = (name: string): boolean =>
  name !== "" && name !== "." && name !== ".." && !/[/\\\u0000]/.test(name);

/** The directory a workspace's entries live in. */
export const feedbackDirectory = (workspace: string): Effect.Effect<string, BadRequestError> =>
  isSegment(workspace)
    ? Effect.succeed(join(workspacesDataDir(), workspace, "feedback"))
    : Effect.fail(new BadRequestError({ message: `not a workspace id: ${workspace}` }));

const checkId = (id: string): Effect.Effect<string, NotFoundError> =>
  ID_SHAPE.test(id)
    ? Effect.succeed(id)
    : Effect.fail(new NotFoundError({ message: `no feedback entry ${id}` }));

/** A fresh id for an entry written at `now`. */
export const newFeedbackId = (now: Date): string => {
  const pad = (n: number): string => String(n).padStart(2, "0");
  const date = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`;
  const time = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789";
  const suffix = Array.from({ length: 4 }, () => alphabet[randomInt(alphabet.length)]).join("");
  return `${date}-${time}-${suffix}`;
};

const codeOf = (cause: unknown): unknown =>
  typeof cause === "object" && cause !== null ? (cause as { code?: unknown }).code : undefined;

const internal =
  (what: string) =>
  (cause: unknown): InternalError =>
    new InternalError({ message: `${what}: ${messageOf(cause)}` });

const decodeCurrent = Schema.decodeUnknownOption(FeedbackEntrySchema);

/** An entry as a file holds it. Entries written before repositories were checkout specs hold a
 * plain path per repository; such a path reads as what converting it always made of it: a new
 * worktree on the change's own branch. The file takes the new shape on its next save. */
const decodeEntry = (raw: unknown): ReturnType<typeof decodeCurrent> => {
  if (typeof raw !== "object" || raw === null) return decodeCurrent(raw);
  const metadata = (raw as { metadata?: unknown }).metadata;
  if (typeof metadata !== "object" || metadata === null) return decodeCurrent(raw);
  const repositories = (metadata as { repositories?: unknown }).repositories;
  if (!Array.isArray(repositories)) return decodeCurrent(raw);
  return decodeCurrent({
    ...raw,
    metadata: {
      ...metadata,
      repositories: repositories
        .filter((repository: unknown) => typeof repository !== "string" || repository.trim() !== "")
        .map((repository: unknown) =>
          typeof repository === "string"
            ? {
                path: repository.trim(),
                location: "new",
                kind: NEW_CHECKOUT_KIND,
                branch: { kind: "change" },
              }
            : repository,
        ),
    },
  });
};

/** Repositories as an entry keeps them: trimmed paths, no empties, each path once (the last
 * spec given for a path wins, in the place the path first appeared), and no spec a change would
 * refuse. */
export const cleanRepositories = (
  specs: readonly CheckoutSpecDto[],
): Effect.Effect<CheckoutSpecDto[], BadRequestError> =>
  Effect.gen(function* () {
    const byPath = new Map<string, CheckoutSpecDto>();
    for (const spec of specs) {
      const path = spec.path.trim();
      if (path === "") continue;
      const problem = checkoutSpecProblem(spec);
      if (problem !== undefined) return yield* new BadRequestError({ message: `${path}: ${problem}` });
      byPath.set(path, { ...spec, path });
    }
    return [...byPath.values()];
  });

/** Tags as people mean them: trimmed, no empties, each once, in the order given. */
export const cleanTags = (tags: readonly string[]): string[] => [
  ...new Set(tags.map((tag) => tag.trim()).filter((tag) => tag !== "")),
];

/** One writer at a time, across every entry: a merge writes several. Not reentrant, so what holds it
 * calls nothing that takes it. */
const lock = Semaphore.makeUnsafe(1);

/** Write the entry through a temporary file and a rename, so a reader never sees half of one. */
const save = (directory: string, entry: FeedbackEntryDto): Effect.Effect<FeedbackEntryDto, InternalError> =>
  Effect.tryPromise({
    try: async () => {
      await mkdir(directory, { recursive: true });
      const path = join(directory, `${entry.id}.json`);
      const temporary = `${path}.${process.pid}.tmp`;
      await writeFile(temporary, `${JSON.stringify(entry, null, 2)}\n`);
      await rename(temporary, path);
      return entry;
    },
    catch: internal(`could not save feedback ${entry.id}`),
  });

/** Every entry of the workspace, newest first. A file that does not read as an entry is skipped. */
export const listFeedback = (
  workspace: string,
): Effect.Effect<FeedbackEntryDto[], BadRequestError | InternalError> =>
  Effect.gen(function* () {
    const directory = yield* feedbackDirectory(workspace);
    return yield* Effect.tryPromise({
      try: async () => {
        let names: string[];
        try {
          names = await readdir(directory);
        } catch (cause) {
          if (codeOf(cause) === "ENOENT") return [];
          throw cause;
        }
        const entries: FeedbackEntryDto[] = [];
        for (const name of names) {
          if (!name.endsWith(".json") || !ID_SHAPE.test(name.slice(0, -5))) continue;
          const text = await readFile(join(directory, name), "utf8").catch(() => undefined);
          if (text === undefined) continue;
          let raw: unknown;
          try {
            raw = JSON.parse(text);
          } catch {
            continue;
          }
          const decoded = decodeEntry(raw);
          if (decoded._tag === "Some") entries.push(decoded.value);
        }
        return entries.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
      },
      catch: internal("could not list feedback"),
    });
  });

/** One entry, or a 404. */
export const readFeedback = (
  workspace: string,
  id: string,
): Effect.Effect<FeedbackEntryDto, BadRequestError | NotFoundError | InternalError> =>
  Effect.gen(function* () {
    const directory = yield* feedbackDirectory(workspace);
    yield* checkId(id);
    const text = yield* Effect.tryPromise({
      try: () => readFile(join(directory, `${id}.json`), "utf8"),
      catch: (cause) =>
        codeOf(cause) === "ENOENT"
          ? new NotFoundError({ message: `no feedback entry ${id}` })
          : internal(`could not read feedback ${id}`)(cause),
    });
    const decoded = (() => {
      try {
        return decodeEntry(JSON.parse(text));
      } catch {
        return undefined;
      }
    })();
    if (decoded?._tag !== "Some") {
      return yield* new InternalError({ message: `feedback ${id} is not a readable entry` });
    }
    return decoded.value;
  });

/** What a new entry is made of, before it has an id. */
export type FeedbackDraft = {
  readonly description: string;
  readonly source: FeedbackSource;
  readonly kind?: FeedbackKind;
  readonly details?: string;
  readonly tags?: readonly string[];
  readonly metadata: FeedbackMetadataDto;
};

/** The creation instant of the last entry this process wrote. */
let lastCreated = 0;

/** When an entry made at `now` was created: `now`, or one millisecond after the last entry when
 * that is not later. The list is ordered by this instant, so two entries made within one
 * millisecond would otherwise fall back to their ids, whose suffix is random. */
const creationInstant = (now: Date): Date => {
  lastCreated = Math.max(now.getTime(), lastCreated + 1);
  return new Date(lastCreated);
};

/** Write a new entry. The description is required and is all that is. Entries a process writes
 * list in the order it wrote them (`creationInstant`). */
export const createFeedback = (
  draft: FeedbackDraft,
  now: Date = new Date(),
): Effect.Effect<FeedbackEntryDto, BadRequestError | InternalError> =>
  Effect.gen(function* () {
    const description = draft.description.trim();
    if (description === "") return yield* new BadRequestError({ message: "feedback needs a description" });
    const directory = yield* feedbackDirectory(draft.metadata.workspace);
    const repositories = yield* cleanRepositories(draft.metadata.repositories);
    const created = creationInstant(now);
    const at = created.toISOString();
    const details = draft.details?.trim();
    const entry: FeedbackEntryDto = {
      id: newFeedbackId(created),
      // An agent reports what went wrong; a person more often has an idea.
      kind: draft.kind ?? (draft.source === "agent" ? "issue" : "idea"),
      status: "open",
      source: draft.source,
      description,
      ...(details ? { details } : {}),
      tags: cleanTags(draft.tags ?? []),
      images: [],
      comments: [],
      metadata: { ...draft.metadata, repositories },
      createdAt: at,
      updatedAt: at,
    };
    const saved = yield* save(directory, entry);
    recordEvent({
      kind: "feedback.created",
      workspace: saved.metadata.workspace,
      ...(saved.metadata.changeId === undefined ? {} : { change: saved.metadata.changeId }),
      title: `Feedback from ${saved.source === "agent" ? (saved.metadata.agent ?? "an agent") : "you"}`,
      detail: description,
    });
    return saved;
  });

/** `value` applied to an optional field: absent keeps, null (or blank) clears. */
const optional = <K extends string>(
  key: K,
  value: string | null | undefined,
  current: string | undefined,
): { [P in K]?: string } => {
  const next = value === undefined ? current : value === null ? undefined : value.trim() || undefined;
  return (next === undefined ? {} : { [key]: next }) as { [P in K]?: string };
};

/** The entry's pickup mark after an edit: absent keeps it, `null` takes it off. A new mark names
 * a workflow and needs a repository (a change with no checkout gives its agent nothing to work
 * in), and an entry that already became a change cannot be marked: nothing would pick it up. */
const pickupAfter = (
  entry: FeedbackEntryDto,
  patch: Pick<FeedbackPatch, "pickup">,
  repositories: readonly CheckoutSpecDto[],
): Effect.Effect<FeedbackPickupDto | undefined, BadRequestError> =>
  Effect.gen(function* () {
    if (entry.mergedInto !== undefined && patch.pickup !== undefined && patch.pickup !== null) {
      return yield* new BadRequestError({
        message: `feedback ${entry.id} was merged into ${entry.mergedInto}: mark that one instead`,
      });
    }
    // An entry the orchestrator turned into a change keeps the mark it was picked up with: the
    // mark is how that change is known as the orchestrator's, so neither a new mark nor taking
    // it off is an edit any more.
    if (entry.convertedTo !== undefined) {
      if (patch.pickup === undefined) return entry.pickup;
      return yield* new BadRequestError({
        message: `feedback ${entry.id} is already the change ${entry.convertedTo}`,
      });
    }
    if (patch.pickup === null) return undefined;
    const workflow = patch.pickup === undefined ? entry.pickup?.workflow : patch.pickup.workflow.trim();
    if (workflow === undefined) return undefined;
    if (workflow === "") {
      return yield* new BadRequestError({ message: "automated pickup needs a workflow" });
    }
    // Checked on every edit of a marked entry, not only the one that marks it: taking the last
    // repository off would leave a queued entry no start could take.
    if (repositories.length === 0) {
      return yield* new BadRequestError({ message: "automated pickup needs a repository" });
    }
    return { workflow };
  });

/** A new comment, before it has an id. */
export type FeedbackCommentDraft = {
  readonly text: string;
  readonly source: FeedbackSource;
  readonly agent?: string;
};

/** The comment a draft makes, written at `now`; `status` is the one the entry is given with it.
 * Its text is required. */
const commentFrom = (
  draft: FeedbackCommentDraft,
  now: Date,
  status?: FeedbackStatus,
): Effect.Effect<FeedbackCommentDto, BadRequestError> =>
  Effect.gen(function* () {
    const text = draft.text.trim();
    if (text === "") {
      return yield* new BadRequestError({
        message: status === undefined ? "a comment needs text" : "a note needs text",
      });
    }
    const agent = draft.agent?.trim();
    return {
      id: newFeedbackId(now),
      source: draft.source,
      ...(agent ? { agent } : {}),
      text,
      ...(status === undefined ? {} : { status }),
      createdAt: now.toISOString(),
    };
  });

/** An edit as the store takes it: the note's author is already known. */
export type FeedbackPatch = Omit<FeedbackUpdateDto, "note"> & { readonly note?: FeedbackCommentDraft };

/** The comments an edit's note adds: none without a note. A note says why the status changes, so
 * it needs one. */
const noteComments = (
  patch: FeedbackPatch,
  now: Date,
): Effect.Effect<readonly FeedbackCommentDto[], BadRequestError> =>
  Effect.gen(function* () {
    if (patch.note === undefined) return [];
    if (patch.status === undefined) {
      return yield* new BadRequestError({ message: "a note needs the status it explains" });
    }
    return [yield* commentFrom(patch.note, now, patch.status)];
  });

/** Apply an edit. Only what the edit names changes; the workspace never does. A note is written
 * with its status in one save, so neither is kept without the other. */
export const updateFeedback = (
  workspace: string,
  id: string,
  patch: FeedbackPatch,
  now: Date = new Date(),
): Effect.Effect<FeedbackEntryDto, BadRequestError | NotFoundError | InternalError> =>
  Effect.gen(function* () {
    const entry = yield* readFeedback(workspace, id);
    const description = patch.description?.trim();
    if (patch.description !== undefined && !description) {
      return yield* new BadRequestError({ message: "feedback needs a description" });
    }
    const meta = patch.metadata ?? {};
    const repositories = meta.repositories
      ? yield* cleanRepositories(meta.repositories)
      : [...entry.metadata.repositories];
    const metadata: FeedbackMetadataDto = {
      workspace: entry.metadata.workspace,
      repositories,
      ...optional("machine", meta.machine, entry.metadata.machine),
      ...optional("changeId", meta.changeId, entry.metadata.changeId),
      ...optional("harness", meta.harness, entry.metadata.harness),
      ...optional("agent", meta.agent, entry.metadata.agent),
      ...optional("sessionName", meta.sessionName, entry.metadata.sessionName),
    };
    const pickup = yield* pickupAfter(entry, patch, repositories);
    const noted = yield* noteComments(patch, now);
    const { details: _details, pickup: _pickup, ...rest } = entry;
    const next: FeedbackEntryDto = {
      ...rest,
      ...(pickup === undefined ? {} : { pickup }),
      ...(description ? { description } : {}),
      ...(patch.kind ? { kind: patch.kind } : {}),
      ...(patch.status ? { status: patch.status } : {}),
      ...optional("details", patch.details, entry.details),
      tags: patch.tags ? cleanTags(patch.tags) : [...entry.tags],
      ...(noted.length ? { comments: [...(entry.comments ?? []), ...noted] } : {}),
      metadata,
      updatedAt: now.toISOString(),
    };
    return yield* save(yield* feedbackDirectory(workspace), next);
  }).pipe(lock.withPermits(1));

/** The entries being turned into a change right now, by workspace and id. In memory like the lock:
 * one left on disk by a crash would keep its entry from ever being converted. */
const converting = new Set<string>();
const claimKey = (workspace: string, id: string): string => `${workspace}/${id}`;

/** Run `use` on the entry while no one else can convert, merge or delete it. Refused when it is a change
 * already, was merged into another, or is being converted. The claim is taken under the lock and
 * `use` runs outside it, since a convert is too slow to hold up every write; the claim goes however
 * `use` ends. */
export const whileConverting = <A, E, R>(
  workspace: string,
  id: string,
  use: (entry: FeedbackEntryDto) => Effect.Effect<A, E, R>,
): Effect.Effect<A, E | BadRequestError | ConflictError | NotFoundError | InternalError, R> =>
  Effect.acquireUseRelease(
    Effect.gen(function* () {
      const entry = yield* readFeedback(workspace, id);
      if (entry.convertedTo) {
        return yield* new ConflictError({
          message: `feedback ${id} is already the change ${entry.convertedTo}`,
        });
      }
      if (entry.mergedInto) {
        return yield* new ConflictError({
          message: `feedback ${id} was merged into ${entry.mergedInto}: convert that one instead`,
        });
      }
      if (converting.has(claimKey(workspace, id))) {
        return yield* new ConflictError({ message: `feedback ${id} is being turned into a change already` });
      }
      converting.add(claimKey(workspace, id));
      return entry;
    }).pipe(lock.withPermits(1)),
    use,
    () => Effect.sync(() => converting.delete(claimKey(workspace, id))),
  );

/** Who turned an entry into a change: a person (the page, a change's agent), or the orchestrator
 * picking it up. */
export type ConvertedBy = "user" | "orchestrator";

/** Record that the entry became a change: done, and pointing at it. The pickup mark stays only
 * when the orchestrator did it — a marked and converted entry is how its change is known as one
 * the orchestrator started, so an entry converted by hand gives its mark up. */
export const markConverted = (
  workspace: string,
  id: string,
  changeId: string,
  by: ConvertedBy,
  now: Date = new Date(),
): Effect.Effect<FeedbackEntryDto, BadRequestError | NotFoundError | InternalError> =>
  Effect.gen(function* () {
    const { pickup, ...entry } = yield* readFeedback(workspace, id);
    return yield* save(yield* feedbackDirectory(workspace), {
      ...entry,
      ...(by === "orchestrator" && pickup !== undefined ? { pickup } : {}),
      status: "done",
      convertedTo: changeId,
      updatedAt: now.toISOString(),
    });
  }).pipe(lock.withPermits(1));

/** Delete an entry for good: its file and its images. Refused while it is being converted. `dismissed` is how one is kept but hidden. */
export const deleteFeedback = (
  workspace: string,
  id: string,
): Effect.Effect<void, BadRequestError | ConflictError | NotFoundError | InternalError> =>
  Effect.gen(function* () {
    yield* readFeedback(workspace, id);
    if (converting.has(claimKey(workspace, id))) {
      return yield* new ConflictError({ message: `feedback ${id} is being turned into a change` });
    }
    const directory = yield* feedbackDirectory(workspace);
    yield* Effect.tryPromise({
      try: async () => {
        await rm(join(directory, id), { recursive: true, force: true });
        await rm(join(directory, `${id}.json`), { force: true });
      },
      catch: internal(`could not delete feedback ${id}`),
    });
  }).pipe(lock.withPermits(1));

/** The directory an entry's images are in. */
export const imagesDirectory = (
  workspace: string,
  id: string,
): Effect.Effect<string, BadRequestError | NotFoundError> =>
  Effect.gen(function* () {
    yield* checkId(id);
    return join(yield* feedbackDirectory(workspace), id);
  });

/** Add a stored image's name to the entry. */
const withImage = (
  workspace: string,
  id: string,
  name: string,
): Effect.Effect<FeedbackEntryDto, BadRequestError | NotFoundError | InternalError> =>
  Effect.gen(function* () {
    const entry = yield* readFeedback(workspace, id);
    return yield* save(yield* feedbackDirectory(workspace), {
      ...entry,
      images: [...entry.images.filter((one) => one !== name), name],
      updatedAt: new Date().toISOString(),
    });
  }).pipe(lock.withPermits(1));

/** Store an uploaded image under the entry, streamed and never held in memory. A name already
 * taken is numbered rather than overwritten; a failed upload leaves no partial file. */
export const addUploadedImage = (
  workspace: string,
  id: string,
  rawName: string,
  body: ReadableStream<Uint8Array> | null,
): Effect.Effect<FeedbackEntryDto, BadRequestError | NotFoundError | InternalError> =>
  Effect.gen(function* () {
    if (body === null) return yield* new BadRequestError({ message: "an image needs a body" });
    yield* readFeedback(workspace, id);
    const directory = yield* imagesDirectory(workspace, id);
    const name = attachmentName(rawName);
    const stored = yield* Effect.tryPromise({
      try: async (signal) => {
        await mkdir(directory, { recursive: true });
        return await streamToFreeFile(directory, name, body, signal);
      },
      catch: internal(`could not store ${name}`),
    });
    if (stored === undefined) return yield* new BadRequestError({ message: "an image needs a body" });
    return yield* withImage(workspace, id, basename(stored));
  });

/** Copy a file on this machine into the entry: an agent's screenshot, named by its path. */
export const addImageFromPath = (
  workspace: string,
  id: string,
  source: string,
): Effect.Effect<FeedbackEntryDto, BadRequestError | NotFoundError | InternalError> =>
  Effect.gen(function* () {
    if (!isAbsolute(source)) {
      return yield* new BadRequestError({ message: `an image path must be absolute: ${source}` });
    }
    const isFile = yield* Effect.tryPromise({
      try: async () => (await stat(source)).isFile(),
      catch: () => new BadRequestError({ message: `no such file: ${source}` }),
    });
    if (!isFile) return yield* new BadRequestError({ message: `not a file: ${source}` });
    yield* readFeedback(workspace, id);
    const directory = yield* imagesDirectory(workspace, id);
    const stored = yield* Effect.tryPromise({
      try: async () => {
        await mkdir(directory, { recursive: true });
        const { path, handle } = await createFreeFile(directory, attachmentName(source));
        await handle.close();
        await copyFile(source, path);
        return basename(path);
      },
      catch: internal(`could not copy ${source}`),
    });
    return yield* withImage(workspace, id, stored);
  });

/** Where one of the entry's images is, when the entry names it. */
export const imagePath = (
  workspace: string,
  id: string,
  name: string,
): Effect.Effect<string, BadRequestError | NotFoundError | InternalError> =>
  Effect.gen(function* () {
    const entry = yield* readFeedback(workspace, id);
    if (!entry.images.includes(name) || attachmentName(name) !== name) {
      return yield* new NotFoundError({ message: `feedback ${id} has no image ${name}` });
    }
    return join(yield* imagesDirectory(workspace, id), name);
  });

/** Remove one image from the entry and from disk. */
export const removeImage = (
  workspace: string,
  id: string,
  name: string,
): Effect.Effect<FeedbackEntryDto, BadRequestError | NotFoundError | InternalError> =>
  Effect.gen(function* () {
    const path = yield* imagePath(workspace, id, name);
    yield* Effect.tryPromise({
      try: () => rm(path, { force: true }),
      catch: internal(`could not remove ${name}`),
    });
    const entry = yield* readFeedback(workspace, id);
    return yield* save(yield* feedbackDirectory(workspace), {
      ...entry,
      images: entry.images.filter((one) => one !== name),
      updatedAt: new Date().toISOString(),
    });
  }).pipe(lock.withPermits(1));

/** Add a comment to the entry, after the ones it has. Its text is required. */
export const addComment = (
  workspace: string,
  id: string,
  draft: FeedbackCommentDraft,
  now: Date = new Date(),
): Effect.Effect<FeedbackEntryDto, BadRequestError | NotFoundError | InternalError> =>
  Effect.gen(function* () {
    const comment = yield* commentFrom(draft, now);
    const entry = yield* readFeedback(workspace, id);
    return yield* save(yield* feedbackDirectory(workspace), {
      ...entry,
      comments: [...(entry.comments ?? []), comment],
      updatedAt: now.toISOString(),
    });
  }).pipe(lock.withPermits(1));

/** Remove one comment from the entry. */
export const removeComment = (
  workspace: string,
  id: string,
  commentId: string,
  now: Date = new Date(),
): Effect.Effect<FeedbackEntryDto, BadRequestError | NotFoundError | InternalError> =>
  Effect.gen(function* () {
    const entry = yield* readFeedback(workspace, id);
    const comments = entry.comments ?? [];
    if (!comments.some((comment) => comment.id === commentId)) {
      return yield* new NotFoundError({ message: `feedback ${id} has no comment ${commentId}` });
    }
    return yield* save(yield* feedbackDirectory(workspace), {
      ...entry,
      comments: comments.filter((comment) => comment.id !== commentId),
      updatedAt: now.toISOString(),
    });
  }).pipe(lock.withPermits(1));

/** Why an entry cannot take part in a merge, or undefined when it can. */
const mergeRefusal = (entry: FeedbackEntryDto): string | undefined =>
  entry.convertedTo !== undefined
    ? `feedback ${entry.id} is already the change ${entry.convertedTo}`
    : entry.mergedInto !== undefined
      ? `feedback ${entry.id} was already merged into ${entry.mergedInto}`
      : undefined;

/** What a merged-in entry adds to the target's details: its own statement and details, under a
 * heading that names it. */
const mergedSection = (source: FeedbackEntryDto): string =>
  [
    `### Merged from ${source.id}`,
    "",
    source.description,
    ...(source.details ? ["", source.details] : []),
  ].join("\n");

/** A source's comment as the target takes it in: the status it was given with was the source's. */
const withoutStatus = ({ status: _status, ...comment }: FeedbackCommentDto): FeedbackCommentDto => comment;

/** Merge `sources` into the entry `id`, in the order given. The target keeps its description, kind
 * and status, and takes in each source's statement and details (a "Merged from" section each), its
 * tags, the repositories it lacks, copies of its images and its comments; it keeps its own pickup
 * mark, else takes the first source's. Each source is then done, points at the target and loses
 * its mark, so it leaves the orchestrator's queue; its own file and images stay.
 *
 * The target is written before the sources: a merge cut off part-way leaves a source open whose
 * content is in the target as well, never content that is nowhere. */
export const mergeFeedback = (
  workspace: string,
  id: string,
  sourceIds: readonly string[],
  now: Date = new Date(),
): Effect.Effect<
  { readonly entry: FeedbackEntryDto; readonly merged: readonly string[] },
  BadRequestError | NotFoundError | InternalError
> =>
  Effect.gen(function* () {
    if (sourceIds.length === 0) {
      return yield* new BadRequestError({ message: "a merge needs at least one entry to merge in" });
    }
    if (sourceIds.includes(id)) {
      return yield* new BadRequestError({ message: `feedback ${id} cannot be merged into itself` });
    }
    if (new Set(sourceIds).size !== sourceIds.length) {
      return yield* new BadRequestError({ message: "an entry is named twice in the merge" });
    }
    const target = yield* readFeedback(workspace, id);
    const sources: FeedbackEntryDto[] = [];
    for (const sourceId of sourceIds) sources.push(yield* readFeedback(workspace, sourceId));
    for (const entry of [target, ...sources]) {
      const refusal = converting.has(claimKey(workspace, entry.id))
        ? `feedback ${entry.id} is being turned into a change`
        : mergeRefusal(entry);
      if (refusal !== undefined) return yield* new BadRequestError({ message: refusal });
    }
    const repositories = [...target.metadata.repositories];
    for (const source of sources) {
      for (const spec of source.metadata.repositories) {
        if (!repositories.some((one) => one.path === spec.path)) repositories.push(spec);
      }
    }
    const pickup = target.pickup ?? sources.find((source) => source.pickup !== undefined)?.pickup;
    if (pickup !== undefined && repositories.length === 0) {
      return yield* new BadRequestError({ message: "automated pickup needs a repository" });
    }
    const directory = yield* feedbackDirectory(workspace);
    const targetImages = join(directory, id);
    const images = [...target.images];
    for (const source of sources) {
      if (source.images.length === 0) continue;
      const from = join(directory, source.id);
      const copied = yield* Effect.tryPromise({
        try: async () => {
          await mkdir(targetImages, { recursive: true });
          const names: string[] = [];
          for (const name of source.images) {
            const { path, handle } = await createFreeFile(targetImages, name);
            await handle.close();
            await copyFile(join(from, name), path);
            names.push(basename(path));
          }
          return names;
        },
        catch: internal(`could not copy the images of ${source.id}`),
      });
      images.push(...copied);
    }
    const details = [target.details, ...sources.map(mergedSection)].filter(
      (part): part is string => part !== undefined && part !== "",
    );
    const comments = [
      ...(target.comments ?? []),
      ...sources.flatMap((source) => (source.comments ?? []).map(withoutStatus)),
    ].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
    const at = now.toISOString();
    const { pickup: _pickup, ...rest } = target;
    const merged = yield* save(directory, {
      ...rest,
      ...(pickup === undefined ? {} : { pickup }),
      details: details.join("\n\n"),
      tags: cleanTags([...target.tags, ...sources.flatMap((source) => source.tags)]),
      images,
      comments,
      metadata: { ...target.metadata, repositories },
      updatedAt: at,
    });
    for (const source of sources) {
      const { pickup: _sourcePickup, ...kept } = source;
      yield* save(directory, { ...kept, status: "done", mergedInto: id, updatedAt: at });
    }
    return { entry: merged, merged: sources.map((source) => source.id) };
  }).pipe(lock.withPermits(1));
