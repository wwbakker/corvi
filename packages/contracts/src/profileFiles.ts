/** The profile files on the wire: the action, subagent profile, harness profile and workflow files
 * that the pages and the command line list, write and delete, one file per request.
 *
 * Each kind has its own directory and parser; where a file can live and how it is listed and
 * addressed are the same for all of them, so they are here once. A harness profile's listing adds
 * its key (`harnessProfiles.ts`). */
import { Schema } from "effect";

/** Where a file was discovered. Built-in files ship with Corvi; a repository file lives in one of
 * the change's checkouts. */
export const ProfileFileSource = Schema.Literals(["builtin", "global", "workspace", "repository"]);
export type ProfileFileSource = typeof ProfileFileSource.Type;

/** One file as its page lists it: the file as written, and what it parses to — or why it does not,
 * shown so it can be fixed right there. */
export const ProfileFileSchema = Schema.Struct({
  scope: ProfileFileSource,
  /** The workspace a workspace file belongs to. */
  workspace: Schema.optional(Schema.String),
  workspaceLabel: Schema.optional(Schema.String),
  /** The repository a repository file belongs to, as its key spells it ("orders-api"). */
  repository: Schema.optional(Schema.String),
  /** The filename without its extension. */
  id: Schema.String,
  path: Schema.String,
  /** The whole file, exactly as it is on disk. */
  text: Schema.String,
  label: Schema.optional(Schema.String),
  /** Present, and `false`, only for a file turned off (`enabled: false`). */
  enabled: Schema.optional(Schema.Literal(false)),
  problems: Schema.optional(Schema.Array(Schema.String)),
  /** What is worth a look in a file that can be used. Only workflow templates have them, as their
   * own scope's files resolve them: a step nothing reaches, an agent step with no instructions.
   * Absent when there are none. */
  warnings: Schema.optional(Schema.Array(Schema.String)),
});
export type ProfileFileDto = typeof ProfileFileSchema.Type;

/** What a page lists: the shipped files, the global ones, and each workspace's own. */
export const ProfileFilesResponseSchema = Schema.Struct({
  workspaces: Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String })),
  files: Schema.Array(ProfileFileSchema),
});
export type ProfileFilesResponseDto = typeof ProfileFilesResponseSchema.Type;

/** What the Repositories view lists: one block per repository of the change's checkouts, its files
 * parsed exactly as the other scopes are. */
export const ProfileRepositoryFilesResponseSchema = Schema.Struct({
  repositories: Schema.Array(
    Schema.Struct({
      repository: Schema.String,
      files: Schema.Array(ProfileFileSchema),
    }),
  ),
});
export type ProfileRepositoryFilesResponseDto = typeof ProfileRepositoryFilesResponseSchema.Type;

/** A file's address in the scopes beside the config file. A repository file is addressed through
 * the change-scoped routes instead, and a built-in is never saved over: the create flow's copy lands
 * in the scope it is picked for. */
export const ProfileFileRefSchema = Schema.Struct({
  scope: Schema.Literals(["global", "workspace"]),
  workspace: Schema.optional(Schema.String),
  id: Schema.String,
});
export type ProfileFileRefDto = typeof ProfileFileRefSchema.Type;

export const ProfileFileWriteSchema = Schema.Struct({
  ...ProfileFileRefSchema.fields,
  text: Schema.String,
});
export type ProfileFileWriteDto = typeof ProfileFileWriteSchema.Type;

/** A repository file's address: the repository name as the discovery key spells it
 * (`repository:orders-api:test`) inside the change the route names. The scope is the route — never
 * a field to get wrong in the body. */
export const ProfileRepositoryFileRefSchema = Schema.Struct({
  repository: Schema.String,
  id: Schema.String,
});
export type ProfileRepositoryFileRefDto = typeof ProfileRepositoryFileRefSchema.Type;

export const ProfileRepositoryFileWriteSchema = Schema.Struct({
  ...ProfileRepositoryFileRefSchema.fields,
  text: Schema.String,
});
export type ProfileRepositoryFileWriteDto = typeof ProfileRepositoryFileWriteSchema.Type;
