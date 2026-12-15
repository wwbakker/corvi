/**
 * File-backed change record, sidecar and extension-file persistence under a set of root pairs.
 *
 * Shared by both the `ChangeStore` Effect service (`./store.ts`) and server callers so every
 * reader and writer uses one lock, one schema, one atomic-write helper, one format-version fence,
 * and one legacy-field migration.
 */
import type { Dirent } from "node:fs";
import { mkdir, readdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { Effect, Schema, Semaphore } from "effect";

import { ChangeWireSchema } from "@corvi/contracts/api";
import { decodePreserving, formatIssues } from "@corvi/contracts/body";
import { ChangeId } from "@corvi/contracts/changes";
import { BadRequestError, DecodeError, InternalError, NotFoundError } from "@corvi/contracts/errors";
import { ChangeConflict, ChangeFormatTooNew, formatTooNew } from "../errors.ts";
import { FORMAT_VERSION, PLAN_FILE, type Change } from "../record.ts";
import { changeDirs, type RootPair } from "./paths.ts";

// Keep the canonical wire schema and the Change record type locked together at compile time.
const _changeMatchesType: Schema.Schema<Change> = ChangeWireSchema;
void _changeMatchesType;

/** The change-root files the change module owns. Sidecar migration reads refuse these names. */
export const CORE_SIDECARS: ReadonlySet<string> = new Set(["change.json", "completion.json", PLAN_FILE]);

export const isNotFound = (cause: unknown): boolean =>
  typeof cause === "object" &&
  cause !== null &&
  "code" in cause &&
  (cause as { code?: string }).code === "ENOENT";

/** The one lock every writer (and ChangeStore reader) of change.json holds in this process so a
 * revision check and the write it guards cannot interleave. */
export const changeRecordLock: Semaphore.Semaphore = Semaphore.makeUnsafe(1);

let tempCounter = 0;

/** Write a file atomically via a unique sibling temp file and rename. */
export const writeFileAtomic = async (path: string, data: string): Promise<void> => {
  const temp = `${path}.${process.pid}.${tempCounter++}.tmp`;
  try {
    await writeFile(temp, data);
    await rename(temp, path);
  } catch (error) {
    await unlink(temp).catch(() => {});
    throw error;
  }
};

/** Migrate legacy `userHarness` / `subagentHarness` keys into `userHarnessProfile` /
 * `subagentHarnessProfile` on read; a record that already carries the new key keeps it. */
export const withHarnessProfileKeys = (raw: Record<string, unknown>): Record<string, unknown> => {
  const { userHarness, subagentHarness, ...rest } = raw;
  return {
    ...rest,
    ...(rest["userHarnessProfile"] === undefined && typeof userHarness === "string"
      ? { userHarnessProfile: userHarness }
      : {}),
    ...(rest["subagentHarnessProfile"] === undefined && typeof subagentHarness === "string"
      ? { subagentHarnessProfile: subagentHarness }
      : {}),
  };
};

const pathExists = (path: string): Effect.Effect<boolean> =>
  Effect.promise(() =>
    stat(path).then(
      () => true,
      () => false,
    ),
  );

const fsEffect = <A>(work: () => Promise<A>): Effect.Effect<A> => Effect.tryPromise(work).pipe(Effect.orDie);

/** Locate the existing directory holding `change.json` for `id`, active roots before archives. */
export const locateChangeDir = (roots: readonly RootPair[], id: string): Effect.Effect<string | null> =>
  Effect.gen(function* () {
    for (const dir of changeDirs(roots, ChangeId.make(id))) {
      if (yield* pathExists(join(dir, "change.json"))) return dir;
    }
    return null;
  });

const decodeChangeRecord = (text: string, dir: string): Effect.Effect<Change, DecodeError> =>
  Effect.gen(function* () {
    const raw = yield* Schema.decodeUnknownEffect(
      Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
    )(text).pipe(
      Effect.mapError(() => new DecodeError({ source: "file", message: `malformed change.json in ${dir}` })),
    );
    return yield* decodePreserving(ChangeWireSchema, withHarnessProfileKeys(raw)).pipe(
      Effect.mapError(
        (error) =>
          new DecodeError({
            source: "file",
            message: `malformed change.json in ${dir}: ${formatIssues(error)}`,
          }),
      ),
    );
  });

const guardFormatVersion = (
  roots: readonly RootPair[],
  id: string,
): Effect.Effect<void, ChangeFormatTooNew> =>
  Effect.gen(function* () {
    const dir = yield* locateChangeDir(roots, id);
    const text = dir
      ? yield* fsEffect(() => readFile(join(dir, "change.json"), "utf8")).pipe(
          Effect.catchDefect(() => Effect.succeed("")),
        )
      : "";
    const raw = yield* Schema.decodeUnknownEffect(
      Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
    )(text).pipe(Effect.orElseSucceed(() => ({}) as Record<string, unknown>));
    const recordFormat = typeof raw.formatVersion === "number" ? raw.formatVersion : 1;
    if (recordFormat > FORMAT_VERSION) return yield* formatTooNew(ChangeId.make(id), recordFormat);
  });

/** Read one change's `change.json` from active roots or archives. `null` means absent. */
export const readChangeRecord = (
  roots: readonly RootPair[],
  id: string,
): Effect.Effect<Change | null, DecodeError> =>
  Effect.gen(function* () {
    const dir = yield* locateChangeDir(roots, id);
    if (!dir) return null;
    const text = yield* fsEffect(() => readFile(join(dir, "change.json"), "utf8"));
    return yield* decodeChangeRecord(text, dir);
  });

type BeforeWrite = {
  readonly current: Change | null;
  readonly unreadable?: DecodeError;
  readonly onto: number;
};

const writeRecord = <E>(
  roots: readonly RootPair[],
  defaultDir: (change: Change) => string,
  start: Change,
  decide: (before: BeforeWrite) => Effect.Effect<Change, E>,
): Effect.Effect<Change, ChangeFormatTooNew | E> =>
  changeRecordLock.withPermits(1)(
    Effect.gen(function* () {
      const dir = (yield* locateChangeDir(roots, start.id)) ?? defaultDir(start);
      yield* fsEffect(() => mkdir(dir, { recursive: true }));
      const read = yield* readChangeRecord(roots, start.id).pipe(Effect.result);
      const before: BeforeWrite =
        read._tag === "Success"
          ? {
              current: read.success,
              onto: Number((read.success as { revision?: unknown } | null)?.revision ?? 0),
            }
          : {
              current: null,
              unreadable: read.failure,
              onto: Number((start as { revision?: unknown }).revision ?? 0),
            };
      const record = yield* decide(before);
      const newest = Math.max(record.formatVersion ?? 0, before.current?.formatVersion ?? 0);
      if (newest > FORMAT_VERSION) return yield* formatTooNew(ChangeId.make(start.id), newest);
      const written = { ...record, revision: before.onto + 1, formatVersion: FORMAT_VERSION };
      yield* fsEffect(() =>
        writeFileAtomic(join(dir, "change.json"), JSON.stringify(written, null, 2) + "\n"),
      );
      return written;
    }),
  );

/** Unconditional record write (creation and fixtures). */
export const writeChangeRecord = (
  roots: readonly RootPair[],
  defaultDir: (change: Change) => string,
  change: Change,
): Effect.Effect<Change, ChangeFormatTooNew> =>
  writeRecord(roots, defaultDir, change, () => Effect.succeed(change));

/** Conditional optimistic-concurrency write onto `expectedRevision`. */
export const writeChangeRecordAt = (
  roots: readonly RootPair[],
  defaultDir: (change: Change) => string,
  change: Change,
  expectedRevision: number,
): Effect.Effect<Change, ChangeFormatTooNew | ChangeConflict | DecodeError> =>
  writeRecord(roots, defaultDir, change, (before) => {
    const changeId = ChangeId.make(change.id);
    if (before.current === null)
      return Effect.fail(
        before.unreadable ??
          new ChangeConflict({
            changeId,
            expected: expectedRevision,
            actual: 0,
            message: `${change.id} is no longer on disk: reload the change and try again`,
          }),
      );
    return before.onto === expectedRevision
      ? Effect.succeed(change)
      : Effect.fail(
          new ChangeConflict({
            changeId,
            expected: expectedRevision,
            actual: before.onto,
            message:
              `${change.id} changed since it was read (expected revision ${expectedRevision}, ` +
              `found ${before.onto}): reload the change and try again`,
          }),
        );
  });

/** Read a sidecar file beside `change.json`, returning `""` when absent or unreadable. */
export const readChangeSidecar = (
  roots: readonly RootPair[],
  id: string,
  name: string,
): Effect.Effect<string> =>
  Effect.gen(function* () {
    const dir = yield* locateChangeDir(roots, id);
    if (!dir) return "";
    return yield* fsEffect(() => readFile(join(dir, name), "utf8")).pipe(
      Effect.catchDefect(() => Effect.succeed("")),
    );
  });

/** Write a sidecar file beside `change.json` under the change record lock. `atomic` writes a
 * temporary file and renames it over the old one, so a reader outside the lock never sees a
 * truncated file — for a file read concurrently, such as a change's workflow. */
export const writeChangeSidecar = (
  roots: readonly RootPair[],
  defaultDir: (change: { readonly id: string }) => string,
  id: string,
  name: string,
  text: string,
  options: { readonly atomic?: boolean } = {},
): Effect.Effect<void, ChangeFormatTooNew> =>
  changeRecordLock.withPermits(1)(
    Effect.gen(function* () {
      yield* guardFormatVersion(roots, id);
      const dir = (yield* locateChangeDir(roots, id)) ?? defaultDir({ id });
      yield* fsEffect(() => mkdir(dir, { recursive: true }));
      const path = join(dir, name);
      yield* fsEffect(() => (options.atomic ? writeFileAtomic(path, text) : writeFile(path, text)));
    }),
  );

const extensionDir = (
  roots: readonly RootPair[],
  defaultDir: (change: Change) => string,
  change: Change,
  name: string,
): Effect.Effect<string> =>
  Effect.map(locateChangeDir(roots, change.id), (dir) => join(dir ?? defaultDir(change), "extensions", name));

const confinedPath = (base: string, path: string): Effect.Effect<string, BadRequestError> => {
  const target = resolve(base, path);
  const rel = relative(base, target);
  return rel.startsWith("..") || isAbsolute(rel)
    ? Effect.fail(new BadRequestError({ message: `extension path escapes its directory: ${path}` }))
    : Effect.succeed(target);
};

/** Recursively list files under one extension's directory inside a change. */
export const listChangeExtensionFiles = (
  roots: readonly RootPair[],
  defaultDir: (change: Change) => string,
  change: Change,
  name: string,
): Effect.Effect<string[], BadRequestError> =>
  Effect.gen(function* () {
    const base = yield* extensionDir(roots, defaultDir, change, name);
    const walk = (dir: string, prefix: string): Effect.Effect<string[], BadRequestError> =>
      Effect.gen(function* () {
        const entries: Dirent[] = yield* fsEffect(() => readdir(dir, { withFileTypes: true })).pipe(
          Effect.catchDefect(() => Effect.succeed([] as Dirent[])),
        );
        const found: string[] = [];
        for (const entry of entries) {
          const path = prefix ? `${prefix}/${entry.name}` : entry.name;
          if (entry.isDirectory()) found.push(...(yield* walk(join(dir, entry.name), path)));
          else if (entry.isFile()) found.push(path);
        }
        return found;
      });
    return (yield* walk(base, "")).sort();
  });

/** Read one file from an extension's store inside a change. */
export const readChangeExtensionFile = (
  roots: readonly RootPair[],
  defaultDir: (change: Change) => string,
  change: Change,
  name: string,
  path: string,
): Effect.Effect<string, BadRequestError | NotFoundError> =>
  Effect.gen(function* () {
    const base = yield* extensionDir(roots, defaultDir, change, name);
    const target = yield* confinedPath(base, path);
    if (!(yield* pathExists(target))) {
      return yield* new NotFoundError({ message: `no such file: ${name}/${path}` });
    }
    return yield* fsEffect(() => readFile(target, "utf8"));
  });

/** Write one file in an extension's store inside a change under the change record lock. */
export const writeChangeExtensionFile = (
  roots: readonly RootPair[],
  defaultDir: (change: Change) => string,
  change: Change,
  name: string,
  path: string,
  text: string,
): Effect.Effect<void, BadRequestError | ChangeFormatTooNew> =>
  changeRecordLock.withPermits(1)(
    Effect.gen(function* () {
      yield* guardFormatVersion(roots, change.id);
      const base = yield* extensionDir(roots, defaultDir, change, name);
      const target = yield* confinedPath(base, path);
      yield* fsEffect(() => mkdir(dirname(target), { recursive: true }));
      yield* fsEffect(() => writeFile(target, text));
    }),
  );

/** Merge one extension's entry in the change record's `extensions` bag under the record lock. */
export const setChangeExtensionData = (
  roots: readonly RootPair[],
  defaultDir: (change: Change) => string,
  change: Change,
  name: string,
  data: unknown,
): Effect.Effect<Change, ChangeFormatTooNew | DecodeError | NotFoundError> =>
  writeRecord(roots, defaultDir, change, (before) => {
    const current = before.current;
    if (current === null)
      return Effect.fail(before.unreadable ?? new NotFoundError({ message: `no such change: ${change.id}` }));
    const extensions = { ...(current.extensions ?? {}) };
    if (data === undefined) delete extensions[name];
    else extensions[name] = data;
    return Effect.succeed({ ...current, extensions });
  });

const directoriesIn = (dir: string): Effect.Effect<string[]> =>
  Effect.tryPromise(() => readdir(dir, { withFileTypes: true })).pipe(
    Effect.map((entries) => entries.filter((e) => e.isDirectory()).map((e) => e.name)),
    Effect.catch(() => Effect.succeed([])),
  );

/** A record the list leaves out because it does not read, said once a process (the list runs on
 * every poll): unsaid, a broken record just disappears, and whatever it held goes unseen. */
const saidSkipped = new Set<string>();
const skippedOnce = (name: string, reason: string): void => {
  const said = `${name}\n${reason}`;
  if (saidSkipped.has(said)) return;
  saidSkipped.add(said);
  console.error(`change ${name}: left out of the list: ${reason}`);
};

/** Best-effort listing across active and archived roots, newest first. */
export const listChangeRecords = (roots: readonly RootPair[]): Effect.Effect<Change[]> =>
  Effect.gen(function* () {
    const listings = yield* Effect.all(
      roots.flatMap(({ root, archiveRoot }) => [directoriesIn(root), directoriesIn(archiveRoot)]),
    );
    const entries = [...new Set(listings.flat())];
    const changes = yield* Effect.forEach(
      entries,
      (name) =>
        readChangeRecord(roots, name).pipe(
          Effect.map((c) => (c ? [c] : [])),
          Effect.catch((error) => {
            skippedOnce(name, error.message);
            return Effect.succeed([] as Change[]);
          }),
        ),
      { concurrency: "unbounded" },
    );
    const byId = new Map(changes.flat().map((c) => [c.id, c]));
    return [...byId.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  });

const describeCause = (cause: unknown): string => (cause instanceof Error ? cause.message : String(cause));

const directoriesInStrict = (dir: string): Effect.Effect<readonly string[], InternalError> =>
  Effect.tryPromise({
    try: async () => {
      try {
        const entries = await readdir(dir, { withFileTypes: true });
        return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
      } catch (cause) {
        if (isNotFound(cause)) return [] as string[];
        throw cause;
      }
    },
    catch: (cause) => new InternalError({ message: `cannot read ${dir}: ${describeCause(cause)}` }),
  });

const readChangeTextStrict = (path: string): Effect.Effect<string | undefined, InternalError> =>
  Effect.tryPromise({
    try: async () => {
      try {
        return await readFile(path, "utf8");
      } catch (cause) {
        if (isNotFound(cause)) return undefined;
        throw cause;
      }
    },
    catch: (cause) => new InternalError({ message: `cannot read ${path}: ${describeCause(cause)}` }),
  });

const readChangeRecordStrict = (
  roots: readonly RootPair[],
  id: string,
): Effect.Effect<Change | null, DecodeError | InternalError> =>
  Effect.gen(function* () {
    for (const dir of changeDirs(roots, ChangeId.make(id))) {
      const text = yield* readChangeTextStrict(join(dir, "change.json"));
      if (text === undefined) continue;
      return yield* decodeChangeRecord(text, dir);
    }
    return null;
  });

/** Strict listing for safety-critical callers (power monitor): propagates read/decode errors. */
export const listChangeRecordsStrict = (
  roots: readonly RootPair[],
): Effect.Effect<Change[], DecodeError | InternalError> =>
  Effect.gen(function* () {
    const listings = yield* Effect.forEach(
      roots.flatMap(({ root, archiveRoot }) => [root, archiveRoot]),
      directoriesInStrict,
      { concurrency: "unbounded" },
    );
    const names = [...new Set(listings.flat())];
    const changes = yield* Effect.forEach(names, (name) => readChangeRecordStrict(roots, name), {
      concurrency: "unbounded",
    });
    const byId = new Map(
      changes.flatMap((change) => (change === null ? [] : [change])).map((change) => [change.id, change]),
    );
    return [...byId.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  });
