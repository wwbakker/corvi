/** Projects on the wire: what the Projects page lists and edits, and `corvi project` prints.
 *
 * A project belongs to a workspace and outlives changes: a folder of plain files with a git history,
 * and a list of repositories. `PROJECT.md` in the folder is its whole record. */
import { Schema } from "effect";

/** The file that makes a folder a project: its frontmatter is the record, its text says what the
 * project is about. */
export const PROJECT_FILE = "PROJECT.md";

const WINDOWS_KEY_PREFIX = "project/";

/** The name a project's windows go by where windows are listed by whose they are: beside the changes',
 * which go by their id. No change id holds a `/`, and neither does a workspace's or a project's id, so
 * a key has one reading. */
export const projectWindowsKey = (workspace: string, project: string): string =>
  `${WINDOWS_KEY_PREFIX}${workspace}/${project}`;

/** A project, by its own id and its workspace's. */
export type ProjectRef = { readonly workspace: string; readonly project: string };

/** The project a key names; undefined for a change's. */
export const projectOfWindowsKey = (key: string): ProjectRef | undefined => {
  if (!key.startsWith(WINDOWS_KEY_PREFIX)) return undefined;
  const named = key.slice(WINDOWS_KEY_PREFIX.length);
  const slash = named.indexOf("/");
  if (slash === -1) return undefined;
  return { workspace: named.slice(0, slash), project: named.slice(slash + 1) };
};

/** The environment variable that gives a change's panes the folder of the project the change belongs to.
 * The server sets it when a pane opens, on a subagent's too. Not one of the pane role's variables: such
 * a pane is the change's. */
export const CHANGE_PROJECT_ENV = "CORVI_CHANGE_PROJECT_DIR";

/** One project, as its `PROJECT.md` says. */
export const ProjectSchema = Schema.Struct({
  /** The folder's name: made from the title when the project was created, and fixed since. */
  id: Schema.String,
  /** The workspace it belongs to, by its id on the server that has the folder. */
  workspace: Schema.String,
  /** The folder on that server's machine. */
  path: Schema.String,
  /** The id, when the file does not say. */
  title: Schema.String,
  /** The repositories it is about, as absolute paths. */
  repositories: Schema.Array(Schema.String),
  archived: Schema.Boolean,
  /** The version of `PROJECT.md` this was read from: what an edit names. */
  revision: Schema.String,
  /** Why `PROJECT.md` could not be read as a project's record. The project is still there, and its
   * files are too. */
  problem: Schema.optional(Schema.String),
});
export type ProjectDto = typeof ProjectSchema.Type;

/** How a project's files stand in its history. */
export const ProjectHistorySchema = Schema.Struct({
  /** The last commit; absent before the first one. */
  latest: Schema.optional(Schema.Struct({ hash: Schema.String, subject: Schema.String, at: Schema.String })),
  /** How many files differ from it: Corvi commits them once they have been quiet for a minute. */
  uncommitted: Schema.Number,
  /** Why Corvi does not commit them. */
  problem: Schema.optional(Schema.String),
});
export type ProjectHistoryDto = typeof ProjectHistorySchema.Type;

export const ProjectListSchema = Schema.Struct({ projects: Schema.Array(ProjectSchema) });
export type ProjectListDto = typeof ProjectListSchema.Type;

/** One project, with what takes a look at its files to say. */
export const ProjectDetailSchema = Schema.Struct({
  ...ProjectSchema.fields,
  history: ProjectHistorySchema,
});
export type ProjectDetailDto = typeof ProjectDetailSchema.Type;

/** A new project. Only the title is required. */
export const ProjectCreateSchema = Schema.Struct({
  title: Schema.String,
  repositories: Schema.optional(Schema.Array(Schema.String)),
  /** What it is about, as Markdown: the text of its `PROJECT.md`. */
  about: Schema.optional(Schema.String),
});
export type ProjectCreateDto = typeof ProjectCreateSchema.Type;

/** An edit of the record, made against the version `revision` names. A field left out is kept. */
export const ProjectUpdateSchema = Schema.Struct({
  revision: Schema.String,
  title: Schema.optional(Schema.String),
  repositories: Schema.optional(Schema.Array(Schema.String)),
  archived: Schema.optional(Schema.Boolean),
});
export type ProjectUpdateDto = typeof ProjectUpdateSchema.Type;
