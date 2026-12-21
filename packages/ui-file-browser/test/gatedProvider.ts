/**
 * A provider whose calls a test can hold and release, for races that must happen in one order:
 * a listing still on its way when a folder opens, a delete still running when the next is asked.
 * No timing: a held call waits until the test releases it, however long that takes.
 *
 *   gate.hold("list", "src")     the next `list("src")` calls wait
 *   gate.release("list", "src")  they go on, and later ones no longer wait
 *   gate.pending()               the calls waiting now, as "list src"
 *
 * `"*"` as the path holds the operation on every path. An interrupted call stops waiting.
 */
import { Effect } from "effect";
import type { FileProvider } from "../src/provider.ts";

export type GatedOperation = "list" | "read" | "write" | "create" | "move" | "copy" | "delete" | "ask";

export type Gate = {
  readonly hold: (operation: GatedOperation, path: string) => void;
  readonly release: (operation: GatedOperation, path: string) => void;
  readonly pending: () => readonly string[];
  /** Wait at the gate for `operation` on `path`: what a gated host step (a question) runs first. */
  readonly pass: (operation: GatedOperation, path: string) => Effect.Effect<void>;
};

export const gate = (): Gate => {
  const held = new Set<string>();
  const waiting: {
    readonly operation: GatedOperation;
    readonly path: string;
    readonly go: () => void;
  }[] = [];
  const keyOf = (operation: GatedOperation, path: string): string => `${operation} ${path}`;
  const isHeld = (operation: GatedOperation, path: string): boolean =>
    held.has(keyOf(operation, path)) || held.has(keyOf(operation, "*"));
  const pass = (operation: GatedOperation, path: string): Effect.Effect<void> =>
    Effect.suspend(() =>
      isHeld(operation, path)
        ? Effect.promise(
            (signal) =>
              new Promise<void>((resolve) => {
                const waiter = { operation, path, go: resolve };
                waiting.push(waiter);
                signal.addEventListener("abort", () => {
                  const index = waiting.indexOf(waiter);
                  if (index >= 0) waiting.splice(index, 1);
                });
              }),
          )
        : Effect.void,
    );
  return {
    hold: (operation, path) => {
      held.add(keyOf(operation, path));
    },
    release: (operation, path) => {
      held.delete(keyOf(operation, path));
      for (const waiter of [...waiting])
        if (!isHeld(waiter.operation, waiter.path)) {
          waiting.splice(waiting.indexOf(waiter), 1);
          waiter.go();
        }
    },
    pending: () => waiting.map((waiter) => keyOf(waiter.operation, waiter.path)),
    pass,
  };
};

/** `provider` with every call passing `gate` first: the provider is asked only once it has. */
export const gated = (provider: FileProvider, through: Gate): FileProvider => ({
  list: (dir) =>
    Effect.andThen(
      through.pass("list", dir),
      Effect.suspend(() => provider.list(dir)),
    ),
  read: (path) =>
    Effect.andThen(
      through.pass("read", path),
      Effect.suspend(() => provider.read(path)),
    ),
  write: (path, content) =>
    Effect.andThen(
      through.pass("write", path),
      Effect.suspend(() => provider.write(path, content)),
    ),
  create: (path, kind, content) =>
    Effect.andThen(
      through.pass("create", path),
      Effect.suspend(() => provider.create(path, kind, content)),
    ),
  move: (from, to) =>
    Effect.andThen(
      through.pass("move", from),
      Effect.suspend(() => provider.move(from, to)),
    ),
  copy: (from, to) =>
    Effect.andThen(
      through.pass("copy", from),
      Effect.suspend(() => provider.copy(from, to)),
    ),
  delete: (path) =>
    Effect.andThen(
      through.pass("delete", path),
      Effect.suspend(() => provider.delete(path)),
    ),
});
