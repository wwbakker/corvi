/**
 * Browser-safe wire shapes of the file API: one set of operations over named roots — a change's
 * folder, a change's checkout of a repository, a project's folder, a workspace's configuration
 * directory, and the read-only shipped files. The schemas are the one statement of the shapes; both halves use them.
 *
 * Every path is relative to its root and `/`-separated; `""` is the root itself. The server
 * refuses a path that leaves the root (absolute, `..`, `.git`, a symlink pointing out). Failures
 * travel as the transport's statuses: 404 nothing there, 409 the path is taken (create, move,
 * copy) or the file changed since it was read (save, delete), 400 any other refusal, read-only
 * included, each with its sentence.
 */
import { Schema } from "effect";

/** Which root a request is about. */
export const FileRootRefSchema = Schema.Union([
  /** The change's own folder: its plan, its workflow, its record. */
  Schema.TaggedStruct("change", { change: Schema.String }),
  /** The change's checkout of a repository, named as the change names it (its path). */
  Schema.TaggedStruct("checkout", { change: Schema.String, repo: Schema.String }),
  /** A project's folder: its `PROJECT.md` and everything beside it. */
  Schema.TaggedStruct("project", { workspace: Schema.String, project: Schema.String }),
  /** A workspace's configuration directory on the server asked. */
  Schema.TaggedStruct("workspace", { workspace: Schema.String }),
  /** The files Corvi ships, read-only. */
  Schema.TaggedStruct("builtin", {}),
]);
export type FileRootRef = typeof FileRootRefSchema.Type;

/** One row of a listing: a file, or a directory. */
export const TreeEntrySchema = Schema.Struct({
  name: Schema.String,
  /** Root-relative path, `/`-separated. */
  path: Schema.String,
  kind: Schema.Literals(["file", "directory"]),
});
export type TreeEntry = typeof TreeEntrySchema.Type;

/** One directory level: directories first, then files, each by name. In a checkout or a project it is git's
 * view (no ignored files, no empty folders); `.git` is never in it. */
export const TreeListingSchema = Schema.Struct({
  entries: Schema.Array(TreeEntrySchema),
});
export type TreeListing = typeof TreeListingSchema.Type;

/** Every file of one root, for quick open: what the tree would show, flattened. Past the limit
 * the list stops and says so. */
export const FileListSchema = Schema.Struct({
  /** Root-relative paths, `/`-separated, sorted. */
  files: Schema.Array(Schema.String),
  truncated: Schema.Boolean,
});
export type FileList = typeof FileListSchema.Type;

/** A file as a viewer shows it. Text carries the revision its edits are based on; an image travels
 * as base64; anything else is described rather than shown. */
export const FileContentSchema = Schema.Union([
  Schema.TaggedStruct("Text", { text: Schema.String, revision: Schema.String, bytes: Schema.Number }),
  Schema.TaggedStruct("Image", { mime: Schema.String, base64: Schema.String, bytes: Schema.Number }),
  Schema.TaggedStruct("Binary", { bytes: Schema.Number }),
  Schema.TaggedStruct("TooLarge", { bytes: Schema.Number, limit: Schema.Number }),
]);
export type FileContent = typeof FileContentSchema.Type;

/** Saving a text file, against the revision it was read at. */
export const FileSaveBodySchema = Schema.Struct({
  root: FileRootRefSchema,
  file: Schema.String,
  text: Schema.String,
  /** The revision the text was edited from; absent writes unconditionally. */
  baseRevision: Schema.optional(Schema.String),
});
export type FileSaveBody = typeof FileSaveBodySchema.Type;

/** What a save answers: the revision the written text has. */
export const FileSavedSchema = Schema.Struct({ revision: Schema.String });
export type FileSaved = typeof FileSavedSchema.Type;

/** Making a new file (empty, or with `content`) or an empty folder. Something already there is
 * never written over; missing folders on the way are made. */
export const FileCreateBodySchema = Schema.Struct({
  root: FileRootRefSchema,
  file: Schema.String,
  /** What to make there; a file when absent. */
  kind: Schema.optional(Schema.Literals(["file", "folder"])),
  /** A new file's text; empty when absent. */
  content: Schema.optional(Schema.String),
});
export type FileCreateBody = typeof FileCreateBodySchema.Type;

/** Renaming or moving one file or folder, within its root or to another root of the same change.
 * Something at `to` is never written over. */
export const FileMoveBodySchema = Schema.Struct({
  root: FileRootRefSchema,
  from: Schema.String,
  to: Schema.String,
  /** The root `to` is in, when it is not `root`: the same change's folder, or another checkout. */
  toRoot: Schema.optional(FileRootRefSchema),
  /** Within a checkout, as `git mv`: the rename staged. A plain rename when absent. */
  git: Schema.optional(Schema.Boolean),
});
export type FileMoveBody = typeof FileMoveBodySchema.Type;

/** Copying a file, or a folder and everything in it, within its root or to another root of the
 * same change. Something at `to` is never written over. */
export const FileCopyBodySchema = Schema.Struct({
  root: FileRootRefSchema,
  from: Schema.String,
  to: Schema.String,
  /** The root `to` is in, when it is not `root`: the same change's folder, or another checkout. */
  toRoot: Schema.optional(FileRootRefSchema),
});
export type FileCopyBody = typeof FileCopyBodySchema.Type;

/** Where a created, moved or copied path now is. In a checkout, `ignored` says git ignores it
 * there, so the tree — git's list — will not show it. */
export const FilePlacedSchema = Schema.Struct({
  file: Schema.String,
  ignored: Schema.optional(Schema.Boolean),
});
export type FilePlaced = typeof FilePlacedSchema.Type;

/** One path a delete would lose for good, and why. */
export const LostPathSchema = Schema.Struct({
  /** Root-relative; a folder that is ignored as a whole is one path, ending in `/`. */
  path: Schema.String,
  reason: Schema.Literals(["modified", "untracked", "ignored", "not-in-git"]),
});
export type LostPath = typeof LostPathSchema.Type;

/** What deleting a file or folder would do, for the question asked first. The delete sends the
 * `revision` back and is a conflict when what would be lost is no longer what was shown. */
export const DeletionAssessmentSchema = Schema.Struct({
  file: Schema.String,
  kind: Schema.Literals(["file", "folder"]),
  /** How many files go, ignored ones included. */
  files: Schema.Number,
  /** The first of what cannot be brought back; `lostCount` is how many there are. */
  lost: Schema.Array(LostPathSchema),
  lostCount: Schema.Number,
  revision: Schema.String,
});
export type DeletionAssessment = typeof DeletionAssessmentSchema.Type;

/** Whether a path of a change's folder is one of the store's own records: a JSON file at the top
 * (`change.json`, `operations.json`, …). The server refuses to write, move, delete or make one
 * there; the Files tab offers none of it. One rule for both. */
export const isChangeRecord = (path: string): boolean =>
  !path.includes("/") && path.toLowerCase().endsWith(".json");

/** Whether a path of a change's folder is its shelves, or in them: the Shelves list applies and
 * deletes those, never the file API. */
export const isChangeShelf = (path: string): boolean => path.split("/")[0]?.toLowerCase() === "shelves";

/** The workspace a root is itself in; absent for the roots that do not name one. A request about it runs
 * as that workspace. */
export const workspaceOfRoot = (root: FileRootRef): string | undefined =>
  root._tag === "workspace" || root._tag === "project" ? root.workspace : undefined;

/** A root as query parameters, for the routes that take no body: `root` names the kind, and the
 * kind's own fields follow under their names. */
export const rootQuery = (root: FileRootRef): URLSearchParams => {
  const query = new URLSearchParams({ root: root._tag });
  switch (root._tag) {
    case "change":
      query.set("change", root.change);
      break;
    case "checkout":
      query.set("change", root.change);
      query.set("repo", root.repo);
      break;
    case "project":
      query.set("workspace", root.workspace);
      query.set("project", root.project);
      break;
    case "workspace":
      query.set("workspace", root.workspace);
      break;
    case "builtin":
      break;
  }
  return query;
};

/** The root a query names, or why it names none. */
export const rootFromQuery = (query: URLSearchParams): FileRootRef | string => {
  const kind = query.get("root");
  const change = query.get("change");
  switch (kind) {
    case "change":
      return change ? { _tag: "change", change } : "the change root needs change";
    case "checkout": {
      const repo = query.get("repo");
      return change && repo ? { _tag: "checkout", change, repo } : "the checkout root needs change and repo";
    }
    case "project": {
      const workspace = query.get("workspace");
      const project = query.get("project");
      return workspace && project
        ? { _tag: "project", workspace, project }
        : "the project root needs workspace and project";
    }
    case "workspace": {
      const workspace = query.get("workspace");
      return workspace ? { _tag: "workspace", workspace } : "the workspace root needs workspace";
    }
    case "builtin":
      return { _tag: "builtin" };
    default:
      return `no such root: ${kind ?? "(none)"}`;
  }
};
