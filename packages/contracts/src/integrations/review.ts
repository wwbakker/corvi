/**
 * Browser-safe request and response types for local repository review. The schemas are the one
 * statement of the wire shapes; the types derive from them, and both halves use those.
 */
import { Schema } from "effect";

/** One file git has something to say about, in the vocabulary git itself uses. */
export const FileChangeSchema = Schema.Struct({
  path: Schema.String,
  /** Status of the index against HEAD, and of the working tree against the index: git's own XY
   * pair, e.g. `M`, `A`, `D`, `R`. A dot means "nothing here" in porcelain v2. */
  index: Schema.String,
  worktree: Schema.String,
  /** Where it will be listed. A file can be both: staged edits with more edits on top. */
  staged: Schema.Boolean,
  unstaged: Schema.Boolean,
  untracked: Schema.Boolean,
  /** Where a renamed file came from, since the new name alone loses the point. */
  from: Schema.optional(Schema.String),
});
export type FileChange = typeof FileChangeSchema.Type;

/** What the review tab knows about one repository: what is uncommitted, and what is committed
 * but not pushed. */
export const LocalStatusSchema = Schema.Struct({
  repo: Schema.String,
  name: Schema.String,
  worktree: Schema.optional(Schema.String),
  files: Schema.mutable(Schema.Array(FileChangeSchema)),
  /** Commits the remote has not got: ahead of the upstream, or everything since the base branch
   * when the branch was never pushed. */
  unpushed: Schema.Number,
  /** Whether the branch has an upstream at all, which decides how it is pushed. */
  tracked: Schema.Boolean,
  error: Schema.optional(Schema.String),
});
export type LocalStatus = typeof LocalStatusSchema.Type;

/** Which file is being looked at: the repository as well, since two repositories may both have
 * a README.md, and the staged half, since that is a different diff of the same path — and whether
 * git knows the file at all, which the status already said, so the diff need not ask again. */
export type Selection = { repo: string; file: string; staged: boolean; untracked: boolean };

/** One commit per repository, with the same message: a change is one piece of work, and its
 * repositories are an implementation detail of where the code lives. */
export type CommitRequest = { message: string; files: Record<string, string[]> };

export const CommitResultSchema = Schema.Struct({
  repo: Schema.String,
  name: Schema.String,
  ok: Schema.Boolean,
  /** Short hash of what was committed, or what git said about the push: the confirmation. */
  hash: Schema.optional(Schema.String),
  error: Schema.optional(Schema.String),
});
export type CommitResult = typeof CommitResultSchema.Type;

/** One row of a checkout's file tree: a file, or a directory that has browsable files in it. */
export const TreeEntrySchema = Schema.Struct({
  name: Schema.String,
  /** Worktree-relative path, `/`-separated: what the file route is asked with. */
  path: Schema.String,
  kind: Schema.Literals(["file", "directory"]),
});
export type TreeEntry = typeof TreeEntrySchema.Type;

/** One directory level of a checkout: directories first, then files, each by name. Ignored files
 * and `.git` are never in it. */
export const TreeListingSchema = Schema.Struct({
  entries: Schema.Array(TreeEntrySchema),
});
export type TreeListing = typeof TreeListingSchema.Type;

/** A file of a checkout as the browser shows it. Text carries the revision its edits are based on,
 * so a save over a file that changed underneath is refused; an image travels as base64, because
 * the wire carries JSON; anything else is described rather than shown. */
export const FileContentSchema = Schema.Union([
  Schema.TaggedStruct("Text", { text: Schema.String, revision: Schema.String, bytes: Schema.Number }),
  Schema.TaggedStruct("Image", { mime: Schema.String, base64: Schema.String, bytes: Schema.Number }),
  Schema.TaggedStruct("Binary", { bytes: Schema.Number }),
  Schema.TaggedStruct("TooLarge", { bytes: Schema.Number, limit: Schema.Number }),
]);
export type FileContent = typeof FileContentSchema.Type;

/** Saving a text file of a checkout, against the revision it was read at. */
export const FileWriteBodySchema = Schema.Struct({
  /** The repository, as the change names it; absent for the change's own folder. */
  path: Schema.optional(Schema.String),
  /** The file, relative to the change's checkout of the repository, or to the change folder. */
  file: Schema.String,
  text: Schema.String,
  /** The revision the text was edited from; absent writes unconditionally. */
  baseRevision: Schema.optional(Schema.String),
});
export type FileWriteBody = typeof FileWriteBodySchema.Type;

/** What a save answers: the revision the written text has. A file that changed on disk since it
 * was read is not written; that is a conflict at the transport, as it is for the plan. */
export const FileSavedSchema = Schema.Struct({ revision: Schema.String });
export type FileSaved = typeof FileSavedSchema.Type;
