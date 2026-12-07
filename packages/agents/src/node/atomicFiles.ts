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

/** A set of locks, one per key, each created the first time an effect run under its key starts.
 * The get-or-create is synchronous, so no fiber can interleave between the lookup and the insert.
 * Each call makes an independent set; the module that calls it owns it. */
export const keyedLock = (): ((
  key: string,
) => <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>) => {
  const locks = new Map<string, Semaphore.Semaphore>();
  const lockFor = (key: string): Semaphore.Semaphore => {
    let lock = locks.get(key);
    if (lock === undefined) {
      lock = Semaphore.makeUnsafe(1);
      locks.set(key, lock);
    }
    return lock;
  };
  return (key) => (effect) => Effect.suspend(() => lockFor(key).withPermits(1)(effect));
};
