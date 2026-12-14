import type { Effect } from "effect";
import { Schema } from "effect";

/**
 * What the browser asks of the files it shows: a root's directories and files, and the operations
 * on them. The host implements it over whatever holds the files (a server API, memory); the
 * browser knows nothing else about where they are.
 *
 * Paths are relative to the root and separated by `/`; `""` is the root itself. A provider refuses
 * a path that leaves its root, and says why with one of the errors below.
 */

export type EntryKind = "file" | "directory";

/** One file or directory, as a listing gives it. */
export type FileEntry = {
  /** The last segment of the path. */
  readonly name: string;
  /** The whole path within the root. */
  readonly path: string;
  readonly kind: EntryKind;
};

/** The path is taken: a create, move or copy would replace it. */
export class FileExistsError extends Schema.TaggedError<FileExistsError>()("FileExistsError", {
  path: Schema.String,
}) {}

/** Nothing is at the path, or its parent directory does not exist. */
export class FileNotFoundError extends Schema.TaggedError<FileNotFoundError>()("FileNotFoundError", {
  path: Schema.String,
}) {}

/** The root cannot be changed: a write, create, move or delete is refused. */
export class ReadOnlyError extends Schema.TaggedError<ReadOnlyError>()("ReadOnlyError", {
  path: Schema.String,
}) {}

/** Any other refusal, in words the browser shows as they are. */
export class FileOperationError extends Schema.TaggedError<FileOperationError>()("FileOperationError", {
  message: Schema.String,
}) {}

export type FileBrowserError = FileExistsError | FileNotFoundError | ReadOnlyError | FileOperationError;

/** The sentence the browser shows for a failed operation. */
export const errorMessage = (error: FileBrowserError): string => {
  switch (error._tag) {
    case "FileExistsError":
      return `${error.path} already exists.`;
    case "FileNotFoundError":
      return `${error.path} does not exist.`;
    case "ReadOnlyError":
      return `${error.path === "" ? "This root" : error.path} is read-only.`;
    case "FileOperationError":
      return error.message;
  }
};

export interface FileProvider {
  /** A directory's entries, in any order: the browser sorts them. */
  readonly list: (dir: string) => Effect.Effect<readonly FileEntry[], FileBrowserError>;
  readonly read: (path: string) => Effect.Effect<string, FileBrowserError>;
  /** Replace an existing file's text. */
  readonly write: (path: string, text: string) => Effect.Effect<void, FileBrowserError>;
  /** Make a new file (with `content`, empty by default) or directory; refused when the path is taken. */
  readonly create: (path: string, kind: EntryKind, content?: string) => Effect.Effect<void, FileBrowserError>;
  /** Rename or move a file or directory; refused when `to` is taken. */
  readonly move: (from: string, to: string) => Effect.Effect<void, FileBrowserError>;
  /** Copy a file, or a directory and everything in it; refused when `to` is taken. */
  readonly copy: (from: string, to: string) => Effect.Effect<void, FileBrowserError>;
  /** Delete a file, or a directory and everything in it. */
  readonly delete: (path: string) => Effect.Effect<void, FileBrowserError>;
}

/** One root the browser can switch to. */
export type FileRoot = {
  /** Stable, and unique among the roots. A root with another provider is another root: the
   * browser starts over on a new provider even under the same id, so a host that swaps one keeps
   * the provider value stable between renders (memoized) and changes it only with the root. */
  readonly id: string;
  /** What the root switcher and the address bar call it. */
  readonly label: string;
  readonly provider: FileProvider;
  /** The browser offers nothing that would change it. The provider refuses such changes anyway. */
  readonly readOnly?: boolean;
};
