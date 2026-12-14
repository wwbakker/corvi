import { Effect } from "effect";
import {
  FileExistsError,
  FileNotFoundError,
  FileOperationError,
  ReadOnlyError,
  type EntryKind,
  type FileBrowserError,
  type FileEntry,
  type FileProvider,
} from "./provider.ts";
import { isWithin, nameOf, normalizePath, parentOf } from "./paths.ts";

/** What a memory provider starts with: files by path, and directories that would otherwise not
 * exist (a file's parents are made for it). */
export type MemorySeed = {
  readonly files?: Readonly<Record<string, string>>;
  readonly directories?: readonly string[];
};

/**
 * A provider over files held in memory, for previews and tests: the sandbox page and the page
 * tests drive the browser through it with no server. It owns its map; nothing else changes it.
 */
export const memoryProvider = (
  seed: MemorySeed,
  options: { readonly readOnly?: boolean } = {},
): FileProvider => {
  /** Path → the file's text, or `null` for a directory. The root is always there. */
  const nodes = new Map<string, string | null>([["", null]]);
  const addParents = (path: string): void => {
    for (let dir = parentOf(path); !nodes.has(dir); dir = parentOf(dir)) nodes.set(dir, null);
  };
  for (const dir of seed.directories ?? []) {
    nodes.set(dir, null);
    addParents(dir);
  }
  for (const [path, text] of Object.entries(seed.files ?? {})) {
    nodes.set(path, text);
    addParents(path);
  }

  /** The path, checked: inside the root, and not the root itself where an entry is meant. */
  const checked = (path: string, allowRoot = false): Effect.Effect<string, FileBrowserError> => {
    const normal = normalizePath(path);
    if (normal === null || normal !== path)
      return Effect.fail(new FileOperationError({ message: `${path} is not a path inside the root.` }));
    if (normal === "" && !allowRoot)
      return Effect.fail(new FileOperationError({ message: "The root itself cannot be changed." }));
    return Effect.succeed(normal);
  };
  const writable = (path: string): Effect.Effect<void, FileBrowserError> =>
    options.readOnly === true ? Effect.fail(new ReadOnlyError({ path })) : Effect.void;
  const directoryAt = (path: string): Effect.Effect<void, FileBrowserError> =>
    nodes.get(path) === null ? Effect.void : Effect.fail(new FileNotFoundError({ path }));
  const free = (path: string): Effect.Effect<void, FileBrowserError> =>
    nodes.has(path) ? Effect.fail(new FileExistsError({ path })) : Effect.void;
  const present = (path: string): Effect.Effect<void, FileBrowserError> =>
    nodes.has(path) ? Effect.void : Effect.fail(new FileNotFoundError({ path }));
  /** The path and everything below it. */
  const subtree = (path: string): readonly string[] => [...nodes.keys()].filter((key) => isWithin(key, path));

  return {
    list: (dir) =>
      Effect.gen(function* () {
        const path = yield* checked(dir, true);
        yield* directoryAt(path);
        return [...nodes.entries()]
          .filter(([key]) => key !== "" && parentOf(key) === path)
          .map(([key, text]): FileEntry => ({
            name: nameOf(key),
            path: key,
            kind: text === null ? "directory" : "file",
          }));
      }),
    read: (file) =>
      Effect.gen(function* () {
        const path = yield* checked(file, true);
        const text = nodes.get(path);
        if (text === undefined) return yield* new FileNotFoundError({ path });
        if (text === null)
          return yield* new FileOperationError({
            message: `${path === "" ? "The root" : path} is a directory.`,
          });
        return text;
      }),
    write: (file, text) =>
      Effect.gen(function* () {
        const path = yield* checked(file);
        yield* writable(path);
        const before = nodes.get(path);
        if (before === undefined) return yield* new FileNotFoundError({ path });
        if (before === null) return yield* new FileOperationError({ message: `${path} is a directory.` });
        nodes.set(path, text);
      }),
    create: (target, kind: EntryKind, content = "") =>
      Effect.gen(function* () {
        const path = yield* checked(target);
        yield* writable(path);
        yield* directoryAt(parentOf(path));
        yield* free(path);
        nodes.set(path, kind === "directory" ? null : content);
      }),
    move: (fromPath, toPath) =>
      Effect.gen(function* () {
        const from = yield* checked(fromPath);
        const to = yield* checked(toPath);
        yield* writable(from);
        yield* present(from);
        yield* free(to);
        if (isWithin(to, from))
          return yield* new FileOperationError({ message: `${from} cannot be moved inside itself.` });
        yield* directoryAt(parentOf(to));
        for (const key of subtree(from)) {
          nodes.set(`${to}${key.slice(from.length)}`, nodes.get(key) ?? null);
          nodes.delete(key);
        }
      }),
    copy: (fromPath, toPath) =>
      Effect.gen(function* () {
        const from = yield* checked(fromPath);
        const to = yield* checked(toPath);
        yield* writable(to);
        yield* present(from);
        yield* free(to);
        if (isWithin(to, from))
          return yield* new FileOperationError({ message: `${from} cannot be copied inside itself.` });
        yield* directoryAt(parentOf(to));
        for (const key of subtree(from)) nodes.set(`${to}${key.slice(from.length)}`, nodes.get(key) ?? null);
      }),
    delete: (target) =>
      Effect.gen(function* () {
        const path = yield* checked(target);
        yield* writable(path);
        yield* present(path);
        for (const key of subtree(path)) nodes.delete(key);
      }),
  };
};
