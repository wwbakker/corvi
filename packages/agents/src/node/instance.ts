/** The filesystem half of subagent instances: one directory per subagent, a `session.json`
 * record, and one file per message. The server is the only writer; every mutation takes the
 * per-subagent lock so two concurrent requests cannot collide on a message number or a record
 * patch.
 *
 * The vocabulary and the derivations are pure (`../instance`). */
import { mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Effect, Schema, Semaphore } from "effect";

import {
  messageFileOf,
  messageFileName,
  nextNumber,
  parseMessage,
  parseRecord,
  pendingInbound,
  renderMessage,
  renderRecord,
  type SubagentMessage,
  type SubagentRecord,
  type SubagentRole,
  type SubagentWithMessages,
} from "../instance.ts";

/** A failure of the instance store's file operations. The store is the only writer, so a
 * failure is ours rather than a caller's; the consumer maps it to the same response it always
 * did, and `message` is the sentence that mapping already showed. */
export class SubagentStoreError extends Schema.TaggedError<SubagentStoreError>()("SubagentStoreError", {
  operation: Schema.Literals(["read", "write", "create", "append", "mutate", "claim", "remove"]),
  message: Schema.String,
  // The cause is an opaque in-process throwable that is never serialized; `Schema.Unknown`
  // preserves it exactly (on decode `Schema.Defect()` is lossy).
  cause: Schema.optional(Schema.Unknown),
}) {}

/** Where a change's subagents live, beside its plan. */
export const subagentsDir = (changeDir: string): string => join(changeDir, "subagents");

export const instanceDir = (changeDir: string, id: string): string => join(subagentsDir(changeDir), id);

/** One lock per subagent directory, created the first time it is needed. Synchronous
 * get-or-create: no fiber can interleave between the read and the set. */
const locks = new Map<string, ReturnType<typeof Semaphore.makeUnsafe>>();
const lockFor = (key: string): ReturnType<typeof Semaphore.makeUnsafe> => {
  let lock = locks.get(key);
  if (lock === undefined) {
    lock = Semaphore.makeUnsafe(1);
    locks.set(key, lock);
  }
  return lock;
};

const withLock = <A, E, R>(
  changeDir: string,
  id: string,
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> => lockFor(`${changeDir}\u0000${id}`).withPermits(1)(effect);

/** The atomic write the record needs: a reader never sees half a file. */
const writeAtomic = (path: string, data: string): Effect.Effect<void, SubagentStoreError> =>
  Effect.tryPromise({
    try: async () => {
      const temp = `${path}.${process.pid}.tmp`;
      await writeFile(temp, data);
      await rename(temp, path);
    },
    catch: (cause) =>
      new SubagentStoreError({
        operation: "write",
        message: cause instanceof Error ? cause.message : String(cause),
        cause,
      }),
  });

const readText = (path: string): Effect.Effect<string | undefined> =>
  Effect.tryPromise({
    try: () => readFile(path, "utf8"),
    catch: (cause) => new SubagentStoreError({ operation: "read", message: path, cause }),
  }).pipe(Effect.orElseSucceed(() => undefined));

/** The message files of one instance, numbered from their filenames and sorted. A file that
 * cannot be parsed is skipped: the server wrote it, so it is a damaged file rather than user
 * input, and one bad line must not take the log down. */
export const readMessages = (changeDir: string, id: string): Effect.Effect<readonly SubagentMessage[]> =>
  Effect.gen(function* () {
    const dir = instanceDir(changeDir, id);
    const names = yield* Effect.tryPromise({
      try: () => readdir(dir),
      catch: (cause) => new SubagentStoreError({ operation: "read", message: dir, cause }),
    }).pipe(Effect.orElseSucceed(() => [] as string[]));
    const messages: SubagentMessage[] = [];
    for (const name of names.sort()) {
      const file = messageFileOf(name);
      if (!file) continue;
      const text = yield* readText(join(dir, name));
      if (text === undefined) continue;
      const parsed = parseMessage(text);
      if (parsed._tag === "Failure") continue;
      messages.push({ ...parsed.success, number: file.number, role: file.role });
    }
    return messages.sort((left, right) => left.number - right.number);
  });

/** Read one instance, or null when it does not exist. */
export const readInstance = (changeDir: string, id: string): Effect.Effect<SubagentWithMessages | null> =>
  Effect.gen(function* () {
    const text = yield* readText(join(instanceDir(changeDir, id), "session.json"));
    if (text === undefined) return null;
    const parsed = parseRecord(text);
    if (parsed._tag === "Failure") return null;
    const messages = yield* readMessages(changeDir, id);
    return { ...parsed.success, messages };
  });

/** Every instance of a change, in id order (which is creation order, the ids carrying a
 * timestamp). */
export const listInstances = (changeDir: string): Effect.Effect<readonly SubagentWithMessages[]> =>
  Effect.gen(function* () {
    const dir = subagentsDir(changeDir);
    const names = yield* Effect.tryPromise({
      try: () => readdir(dir),
      catch: (cause) => new SubagentStoreError({ operation: "read", message: dir, cause }),
    }).pipe(Effect.orElseSucceed(() => [] as string[]));
    const instances: SubagentWithMessages[] = [];
    for (const name of names.sort()) {
      const found = yield* readInstance(changeDir, name);
      if (found) instances.push(found);
    }
    return instances;
  });

/** Whether a filesystem failure is "the path is not there" — the one read error a strict read
 * treats as "nothing to read" rather than a failure. */
const isMissing = (cause: unknown): boolean =>
  typeof cause === "object" && cause !== null && (cause as { code?: unknown }).code === "ENOENT";

/** A `readText` that propagates a real read failure instead of folding it into `undefined`: a
 * missing file is still "no file", every other failure is a `SubagentStoreError`. */
const readTextStrict = (path: string): Effect.Effect<string | undefined, SubagentStoreError> =>
  Effect.tryPromise({
    try: () => readFile(path, "utf8"),
    catch: (cause) => new SubagentStoreError({ operation: "read", message: path, cause }),
  }).pipe(
    Effect.catch((error) =>
      isMissing(error.cause) ? Effect.succeed<string | undefined>(undefined) : Effect.fail(error),
    ),
  );

/** One instance read strictly: an unreadable or damaged `session.json` fails rather than
 * reading as absent, so an agent it hides cannot be mistaken for no agent. A missing record is
 * still null. */
export const readInstanceStrict = (
  changeDir: string,
  id: string,
): Effect.Effect<SubagentWithMessages | null, SubagentStoreError> =>
  Effect.gen(function* () {
    const path = join(instanceDir(changeDir, id), "session.json");
    const text = yield* readTextStrict(path);
    if (text === undefined) return null;
    const parsed = parseRecord(text);
    if (parsed._tag === "Failure") {
      return yield* new SubagentStoreError({
        operation: "read",
        message: `${path}: ${parsed.failure.join("; ")}`,
      });
    }
    const messages = yield* readMessages(changeDir, id);
    return { ...parsed.success, messages };
  });

/** Every instance of a change, read strictly for the power monitor: a missing store is empty,
 * but any other read failure propagates instead of reading as "no subagents". */
export const listInstancesStrict = (
  changeDir: string,
): Effect.Effect<readonly SubagentWithMessages[], SubagentStoreError> =>
  Effect.gen(function* () {
    const dir = subagentsDir(changeDir);
    const names = yield* Effect.tryPromise({
      try: () => readdir(dir),
      catch: (cause) => new SubagentStoreError({ operation: "read", message: dir, cause }),
    }).pipe(
      Effect.catch((error) => (isMissing(error.cause) ? Effect.succeed([] as string[]) : Effect.fail(error))),
    );
    const instances: SubagentWithMessages[] = [];
    for (const name of names.sort()) {
      const found = yield* readInstanceStrict(changeDir, name);
      if (found) instances.push(found);
    }
    return instances;
  });

/** Create a record and its directory. Refuses to overwrite an existing instance. */
export const createInstance = (
  changeDir: string,
  record: SubagentRecord,
): Effect.Effect<void, SubagentStoreError> =>
  withLock(
    changeDir,
    record.id,
    Effect.gen(function* () {
      const dir = instanceDir(changeDir, record.id);
      const existing = yield* readText(join(dir, "session.json"));
      if (existing !== undefined) {
        return yield* new SubagentStoreError({
          operation: "create",
          message: `subagent "${record.id}" already exists`,
        });
      }
      yield* Effect.tryPromise({
        try: () => mkdir(dir, { recursive: true }),
        catch: (cause) =>
          new SubagentStoreError({
            operation: "create",
            message: cause instanceof Error ? cause.message : String(cause),
            cause,
          }),
      });
      yield* writeAtomic(join(dir, "session.json"), renderRecord(record));
    }),
  );

/** Replace a record's file. Callers pass a record they read under the same lock. */
export const writeRecord = (
  changeDir: string,
  record: SubagentRecord,
): Effect.Effect<void, SubagentStoreError> =>
  withLock(
    changeDir,
    record.id,
    writeAtomic(join(instanceDir(changeDir, record.id), "session.json"), renderRecord(record)),
  );

/** Append one message, assigning its number under the lock so two concurrent sends cannot
 * collide. Returns the message as written. */
export const appendMessage = (
  changeDir: string,
  id: string,
  input: {
    readonly role: SubagentRole;
    readonly body: string;
    readonly at: string;
    readonly pane?: string;
    readonly inReplyTo?: number;
  },
): Effect.Effect<SubagentMessage, SubagentStoreError> =>
  withLock(
    changeDir,
    id,
    Effect.gen(function* () {
      const messages = yield* readMessages(changeDir, id);
      const message: SubagentMessage = {
        number: nextNumber(messages),
        role: input.role,
        at: input.at,
        body: input.body,
        ...(input.pane === undefined ? {} : { pane: input.pane }),
        ...(input.inReplyTo === undefined ? {} : { inReplyTo: input.inReplyTo }),
      };
      const dir = instanceDir(changeDir, id);
      yield* Effect.tryPromise({
        try: () => mkdir(dir, { recursive: true }),
        catch: (cause) =>
          new SubagentStoreError({
            operation: "append",
            message: cause instanceof Error ? cause.message : String(cause),
            cause,
          }),
      });
      yield* writeAtomic(join(dir, messageFileName(message.number, message.role)), renderMessage(message));
      return message;
    }),
  );

/** A change-level lock, for the operations that span instances: create's idempotency scan, and
 * removal. Per-subagent locks do not help when the thing being decided is which subagent. */
const changeLocks = new Map<string, ReturnType<typeof Semaphore.makeUnsafe>>();
const changeLockFor = (changeDir: string): ReturnType<typeof Semaphore.makeUnsafe> => {
  let lock = changeLocks.get(changeDir);
  if (lock === undefined) {
    lock = Semaphore.makeUnsafe(1);
    changeLocks.set(changeDir, lock);
  }
  return lock;
};

const withChangeLock = <A, E, R>(changeDir: string, effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
  changeLockFor(changeDir).withPermits(1)(effect);

/** A mutation that may or may not write the record, decided from the record read under the lock.
 * This is the primitive that makes read-modify-write atomic: the caller never reads the record
 * itself and then writes it back outside the lock. */
export type Mutation<A> =
  | { readonly write: false; readonly result: A }
  | { readonly write: true; readonly record: SubagentRecord; readonly result: A };

export const mutateRecord = <A>(
  changeDir: string,
  id: string,
  fn: (record: SubagentWithMessages) => Mutation<A>,
): Effect.Effect<A, SubagentStoreError> =>
  withLock(
    changeDir,
    id,
    Effect.gen(function* () {
      const record = yield* readInstance(changeDir, id);
      if (record === null) {
        return yield* new SubagentStoreError({ operation: "mutate", message: `no such subagent: ${id}` });
      }
      const mutation = fn(record);
      if (mutation.write) {
        yield* writeAtomic(join(instanceDir(changeDir, id), "session.json"), renderRecord(mutation.record));
      }
      return mutation.result;
    }),
  );

/** Append a message and patch the record in one locked step. A message carrying an idempotency
 * `key` that is already present is returned as-is, with `replayed: true`, and nothing is written:
 * a retried send/turn appends once. */
export const appendMessageAndPatch = (
  changeDir: string,
  id: string,
  input: {
    readonly role: SubagentRole;
    readonly body: string;
    readonly at: string;
    readonly pane?: string;
    readonly key?: string;
    readonly inReplyTo?: number;
    /** Without `inReplyTo`, attribute the message to the turn in flight, read under the same lock:
     * for a relay that cannot know the message number it answers (agy's, whose messages the server
     * delivers). */
    readonly inReplyToInFlight?: boolean;
  },
  patch: (record: SubagentWithMessages, message: SubagentMessage) => SubagentRecord,
): Effect.Effect<{ readonly message: SubagentMessage; readonly replayed: boolean }, SubagentStoreError> =>
  withLock(
    changeDir,
    id,
    Effect.gen(function* () {
      const record = yield* readInstance(changeDir, id);
      if (record === null) {
        return yield* new SubagentStoreError({ operation: "append", message: `no such subagent: ${id}` });
      }
      if (input.key !== undefined) {
        const existing = record.messages.find((message) => message.key === input.key);
        if (existing) return { message: existing, replayed: true };
      }
      const inReplyTo = input.inReplyTo ?? (input.inReplyToInFlight === true ? record.inFlight : undefined);
      const message: SubagentMessage = {
        number: nextNumber(record.messages),
        role: input.role,
        at: input.at,
        body: input.body,
        ...(input.pane === undefined ? {} : { pane: input.pane }),
        ...(input.key === undefined ? {} : { key: input.key }),
        ...(inReplyTo === undefined ? {} : { inReplyTo }),
      };
      const dir = instanceDir(changeDir, id);
      yield* writeAtomic(join(dir, messageFileName(message.number, message.role)), renderMessage(message));
      yield* writeAtomic(
        join(dir, "session.json"),
        renderRecord(patch({ ...record, messages: [...record.messages, message] }, message)),
      );
      return { message, replayed: false };
    }),
  );

export type Claim =
  | { readonly status: "message"; readonly message: SubagentMessage; readonly redelivered: boolean }
  | { readonly status: "interrupted" }
  | { readonly status: "none" };

/** Claim the next inbound message for the extension, atomically: if a turn is already in flight
 * this answers `interrupted` (or redelivers that message when `redeliverAfter` says the caller
 * has not seen it); otherwise it advances the delivery cursor and the in-flight marker together
 * under the lock, so two concurrent `next` calls cannot both claim the same message. */
export const claimInbound = (
  changeDir: string,
  id: string,
  at: string,
  redeliverAfter?: number,
  /** For a harness whose turns the server delivers: the window the claim is for, written with the
   * claim under the same lock, so no reader sees the claim with an older window's name. */
  inFlightWindow?: string,
): Effect.Effect<Claim, SubagentStoreError> =>
  withLock(
    changeDir,
    id,
    Effect.gen(function* () {
      const record = yield* readInstance(changeDir, id);
      if (record === null) {
        return yield* new SubagentStoreError({ operation: "claim", message: `no such subagent: ${id}` });
      }
      if (record.inFlight !== undefined) {
        if (redeliverAfter !== undefined && redeliverAfter < record.inFlight) {
          const message = record.messages.find((one) => one.number === record.inFlight);
          if (message) return { status: "message", message, redelivered: true } as const;
        }
        return { status: "interrupted" } as const;
      }
      const pending = pendingInbound(record);
      if (pending === undefined) return { status: "none" } as const;
      yield* writeAtomic(
        join(instanceDir(changeDir, id), "session.json"),
        renderRecord({
          ...record,
          deliveredThrough: pending.number,
          inFlight: pending.number,
          inFlightWindow,
          log: [...record.log, { kind: "turn_started", at, note: `message ${pending.number}` }],
        }),
      );
      return { status: "message", message: pending, redelivered: false } as const;
    }),
  );

/** Undo a claim whose message never reached the harness (its window failed to start, or typing it
 * in failed): the message is pending again and nothing is in flight. Only the claim named is
 * released, so a newer claim is never undone. Answers whether there was one to release. */
export const releaseClaim = (
  changeDir: string,
  id: string,
  claimed: number,
  at: string,
): Effect.Effect<boolean, SubagentStoreError> =>
  withLock(
    changeDir,
    id,
    Effect.gen(function* () {
      const record = yield* readInstance(changeDir, id);
      if (record === null || record.inFlight !== claimed) return false;
      const before = record.messages
        .filter((message) => message.role !== "subagent" && message.number < claimed)
        .reduce((highest, message) => Math.max(highest, message.number), 0);
      yield* writeAtomic(
        join(instanceDir(changeDir, id), "session.json"),
        renderRecord({
          ...record,
          inFlight: undefined,
          inFlightWindow: undefined,
          deliveredThrough: Math.min(record.deliveredThrough ?? 0, before),
          log: [...record.log, { kind: "continued", at, note: `message ${claimed} was not delivered` }],
        }),
      );
      return true;
    }),
  );

/** Remove an instance's directory. Used to roll back a create whose launcher failed, so a failed
 * create leaves nothing behind. */
export const removeInstance = (changeDir: string, id: string): Effect.Effect<void, SubagentStoreError> =>
  withLock(
    changeDir,
    id,
    Effect.tryPromise({
      try: () => rm(instanceDir(changeDir, id), { recursive: true, force: true }),
      catch: (cause) =>
        new SubagentStoreError({
          operation: "remove",
          message: cause instanceof Error ? cause.message : String(cause),
          cause,
        }),
    }),
  );

/** The record of an instance created with an idempotency key, if one exists: the create route
 * returns it instead of minting a second instance. Under the change-level lock, so two concurrent
 * retries cannot both miss it. */
export const findCreatedByKey = (
  changeDir: string,
  key: string,
): Effect.Effect<SubagentWithMessages | null, SubagentStoreError> =>
  withChangeLock(
    changeDir,
    Effect.gen(function* () {
      const instances = yield* listInstances(changeDir);
      return instances.find((instance) => instance.createdKey === key) ?? null;
    }),
  );

/** Run a create's whole body under the change lock, so a same-key retry cannot race. */
export const withCreateLock = <A, E, R>(
  changeDir: string,
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> => withChangeLock(changeDir, effect);

/** The path a record's file is at, for a caller that wants to show it. */
export const recordPath = (changeDir: string, id: string): string =>
  join(instanceDir(changeDir, id), "session.json");

/** Re-exported so the server does not reach into the pure module for the common types. */
export type { SubagentRecord, SubagentMessage, SubagentWithMessages };

/** Re-exported with the store so `@corvi/agents/node` keeps the predicate `claimInbound` delivers
 * by; its definition lives in the pure module (`../instance`). */
export { pendingInbound };
