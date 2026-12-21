/**
 * The browser's file operations, as programs over a provider. Each answers with the path it
 * produced, so the browser can put its cursor there; a failure is the provider's typed error.
 */
import { Effect } from "effect";
import { FileOperationError, type EntryKind, type FileBrowserError, type FileProvider } from "./provider.ts";
import { isWithin, joinPath, nameOf, parentOf, splitName } from "./paths.ts";
import type { FileTemplate } from "./types.ts";

/** The names a copy tries in turn: `a.md`, `a copy.md`, `a copy 2.md`, … */
export const copyName = (name: string, attempt: number): string => {
  if (attempt === 0) return name;
  const [stem, extension] = splitName(name);
  return `${stem} copy${attempt === 1 ? "" : ` ${attempt}`}${extension}`;
};

/** The first of `copyName`'s names that `dir` does not hold yet. */
export const freeName = (
  provider: FileProvider,
  dir: string,
  name: string,
): Effect.Effect<string, FileBrowserError> =>
  Effect.gen(function* () {
    const taken = new Set((yield* provider.list(dir)).map((entry) => entry.name));
    for (let attempt = 0; ; attempt++) {
      const candidate = copyName(name, attempt);
      if (!taken.has(candidate)) return candidate;
    }
  });

/** One entry on the browser's clipboard. */
export type ClipEntry = { readonly path: string; readonly kind: EntryKind };

/** What a cut or a copy put on the browser's clipboard: one entry or several. */
export type Clip = { readonly mode: "copy" | "cut"; readonly entries: readonly ClipEntry[] };

/** What `inTurn` did: the items done, with their results, and the one that failed, if one did. */
export type InTurn<I, B> = {
  readonly done: readonly { readonly item: I; readonly value: B }[];
  readonly failed?: { readonly item: I; readonly error: FileBrowserError };
};

/** Run `op` on each item in order, stopping at the first failure. It never fails: what was done
 * before the failure stays done, and the view applies it before it reports the failure. */
export const inTurn = <I, B>(
  items: readonly I[],
  op: (item: I) => Effect.Effect<B, FileBrowserError>,
): Effect.Effect<InTurn<I, B>> =>
  Effect.gen(function* () {
    const done: { readonly item: I; readonly value: B }[] = [];
    for (const item of items) {
      const result = yield* Effect.result(op(item));
      if (result._tag === "Failure") return { done, failed: { item, error: result.failure } };
      done.push({ item, value: result.success });
    }
    return { done };
  });

/**
 * Paste one clipped entry into `dir`. A copy takes a free name beside what is there; a cut keeps
 * its name, and is refused where that name is taken. A cut pasted where it already is changes
 * nothing.
 */
export const pasteOne = (
  provider: FileProvider,
  clip: { readonly mode: Clip["mode"] } & ClipEntry,
  dir: string,
  check?: PathCheck,
): Effect.Effect<string, FileBrowserError> =>
  Effect.gen(function* () {
    if (clip.kind === "directory" && isWithin(dir, clip.path))
      return yield* new FileOperationError({
        message: `${nameOf(clip.path)} cannot be ${clip.mode === "cut" ? "moved" : "copied"} inside itself.`,
      });
    if (clip.mode === "cut") {
      if (parentOf(clip.path) === dir) return clip.path;
      const to = joinPath(dir, nameOf(clip.path));
      yield* checked(to, check);
      yield* provider.move(clip.path, to);
      return to;
    }
    const to = joinPath(dir, yield* freeName(provider, dir, nameOf(clip.path)));
    yield* checked(to, check);
    yield* provider.copy(clip.path, to);
    return to;
  });

/** A template's content for the name typed. */
const contentFor = (
  content: FileTemplate["content"] | undefined,
  name: string,
): Effect.Effect<string, FileBrowserError> | undefined =>
  content === undefined ? undefined : typeof content === "function" ? content(name) : content;

/** Make a file or directory called `name` in `dir`. */
export const createEntry = (
  provider: FileProvider,
  dir: string,
  name: string,
  kind: EntryKind,
  content?: FileTemplate["content"],
  check?: PathCheck,
): Effect.Effect<string, FileBrowserError> =>
  Effect.gen(function* () {
    const valid = yield* validName(name);
    const path = joinPath(dir, valid);
    yield* checked(path, check);
    const made = contentFor(content, valid);
    const text = made === undefined ? undefined : yield* made;
    yield* provider.create(path, kind, text);
    return path;
  });

/** Make a folder called `name` in `dir` holding the template's one file (`inFolder`), its content
 * given the folder's name. */
export const createFolderWith = (
  provider: FileProvider,
  dir: string,
  name: string,
  template: FileTemplate & { readonly inFolder: string },
  check?: PathCheck,
): Effect.Effect<{ readonly folder: string; readonly file: string }, FileBrowserError> =>
  Effect.gen(function* () {
    const valid = yield* validName(name);
    const folder = joinPath(dir, valid);
    const file = joinPath(folder, template.inFolder);
    yield* checked(folder, check);
    yield* checked(file, check);
    const text = yield* contentFor(template.content, valid) ?? Effect.succeed("");
    yield* provider.create(folder, "directory");
    yield* provider.create(file, "file", text);
    return { folder, file };
  });

/** Rename an entry in place, or move it: a new name with a `/` in it is a path from the root. */
export const renameEntry = (
  provider: FileProvider,
  from: string,
  typed: string,
  check?: PathCheck,
): Effect.Effect<string, FileBrowserError> =>
  Effect.gen(function* () {
    const trimmed = typed.trim();
    const to = trimmed.includes("/")
      ? trimmed.replace(/^\/+|\/+$/g, "")
      : joinPath(parentOf(from), yield* validName(trimmed));
    if (to === from) return from;
    if (to.split("/").some((part) => part === "" || part === "." || part === ".."))
      return yield* new FileOperationError({ message: `${typed} is not a path inside the root.` });
    yield* checked(to, check);
    yield* provider.move(from, to);
    return to;
  });

/** Move an entry into another directory, keeping its name: what "Move to…" does. */
export const moveInto = (
  provider: FileProvider,
  from: string,
  dir: string,
  check?: PathCheck,
): Effect.Effect<string, FileBrowserError> =>
  pasteOne(provider, { mode: "cut", path: from, kind: "directory" }, dir, check);

/** A host's reason to refuse a path (`FileBrowserProps.checkPath`). */
export type PathCheck = (path: string) => string | undefined;

/** Refused, with the host's reason, before anything is sent. */
const checked = (path: string, check: PathCheck | undefined): Effect.Effect<void, FileBrowserError> => {
  const reason = check?.(path);
  return reason === undefined ? Effect.void : Effect.fail(new FileOperationError({ message: reason }));
};

const validName = (name: string): Effect.Effect<string, FileBrowserError> => {
  const trimmed = name.trim();
  if (trimmed === "" || trimmed === "." || trimmed === "..")
    return Effect.fail(new FileOperationError({ message: "A name is needed." }));
  if (trimmed.includes("/"))
    return Effect.fail(new FileOperationError({ message: "A name cannot contain /." }));
  return Effect.succeed(trimmed);
};

/** What a typed path is: a folder that lists, or else a file its folder lists (when `files`). A
 * path that is neither fails with the provider's own failure for it as a folder. */
export const locate = (
  provider: FileProvider,
  path: string,
  { files }: { readonly files: boolean },
): Effect.Effect<"directory" | "file", FileBrowserError> => {
  const asFile = (notAFolder: FileBrowserError): Effect.Effect<"file", FileBrowserError> =>
    provider.list(parentOf(path)).pipe(
      // A folder above that is missing too: the path itself is what does not exist.
      Effect.catchTag("FileNotFoundError", () => Effect.fail(notAFolder)),
      Effect.flatMap((entries) =>
        entries.some((entry) => entry.path === path && entry.kind === "file")
          ? Effect.succeed("file" as const)
          : Effect.fail(notAFolder),
      ),
    );
  return provider.list(path).pipe(
    Effect.as("directory" as const),
    Effect.catch((error) => (files ? asFile(error) : Effect.fail(error))),
  );
};
