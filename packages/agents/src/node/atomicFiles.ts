/** The two file-safety pieces the node half of this package shares: a write that a concurrent
 * reader sees whole (a sibling file renamed over the target), and a lock per key so two fibers in
 * this process never interleave a read-modify-write of the same thing. Internal to the package. */
import { randomUUID } from "node:crypto";
import { chmod, rename, rm, writeFile } from "node:fs/promises";
import { Effect, Schema, Semaphore } from "effect";

/** Why an atomic write failed: writing the temporary sibling, or renaming it over `path`. */
export class AtomicWriteError extends Schema.TaggedError<AtomicWriteError>()("AtomicWriteError", {
  path: Schema.String,
  step: Schema.Literals(["write", "replace"]),
  // An opaque in-process throwable that is never serialized.
  cause: Schema.optional(Schema.Unknown),
}) {}

/** Write `content` (utf8) to `path` through a `${path}.<uuid>.tmp` sibling renamed over it, so a
 * reader sees a whole old file or a whole new one. With `mode`, the file gets exactly that mode
 * (set after the write, so the umask does not narrow it); without, the mode a new file gets. The
 * write and the rename run uninterruptibly and any failure removes the temporary file, so neither
 * a failure nor an interruption leaves one behind. The parent directory must exist. */
export const writeFileAtomic = (
  path: string,
  content: string,
  options: { readonly mode?: number } = {},
): Effect.Effect<void, AtomicWriteError> =>
  Effect.suspend(() => {
    // A fresh name on every run, so a retried or repeated effect never shares one.
    const temporary = `${path}.${randomUUID()}.tmp`;
    const { mode } = options;
    return Effect.tryPromise({
      try: async () => {
        await writeFile(
          temporary,
          content,
          mode === undefined ? { encoding: "utf8" } : { encoding: "utf8", mode },
        );
        if (mode !== undefined) await chmod(temporary, mode);
      },
      catch: (cause) => new AtomicWriteError({ path, step: "write", cause }),
    }).pipe(
      Effect.andThen(
        Effect.tryPromise({
          try: () => rename(temporary, path),
          catch: (cause) => new AtomicWriteError({ path, step: "replace", cause }),
        }),
      ),
      Effect.onError(() => Effect.promise(() => rm(temporary, { force: true }).catch(() => undefined))),
      Effect.uninterruptible,
    );
  });

/** A set of locks, one per key. A key's lock is made when an effect run under it starts and no
 * other is running or waiting under that key, and forgotten when the last of them ends: a set
 * keyed by something that keeps coming (a subagent's id, a file's path) holds only the keys in
 * use, not every key it has ever seen. The count is taken and given back synchronously, so no
 * fiber can interleave between a lookup and its insert or its removal, and an effect that waits
 * keeps the lock it waits for alive. Each call makes an independent set; the module that calls it
 * owns it. */
export const keyedLock = (): ((
  key: string,
) => <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>) => {
  type Held = { readonly lock: Semaphore.Semaphore; users: number };
  const locks = new Map<string, Held>();
  const enter = (key: string): Held => {
    let held = locks.get(key);
    if (held === undefined) {
      held = { lock: Semaphore.makeUnsafe(1), users: 0 };
      locks.set(key, held);
    }
    held.users += 1;
    return held;
  };
  const leave = (key: string, held: Held): void => {
    held.users -= 1;
    // Only its own entry: a key that was forgotten and made again belongs to its new users.
    if (held.users === 0 && locks.get(key) === held) locks.delete(key);
  };
  return (key) => (effect) =>
    Effect.acquireUseRelease(
      Effect.sync(() => enter(key)),
      (held) => held.lock.withPermits(1)(effect),
      (held) => Effect.sync(() => leave(key, held)),
    );
};
