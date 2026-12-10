/** The file operations of the action, subagent, harness profile and workflow namespaces: one profile
 * file per request, by scope, plus the repository-scope block of one change.
 *
 * The namespaces differ only in their paths and their response schemas; the routes' methods and the
 * query spelling are the same, so they live here once. The request shapes are the contracts'. */
import type { Schema } from "effect";

import type { ChangeId } from "@corvi/contracts/changes";
import type {
  ProfileFileRefDto,
  ProfileFileWriteDto,
  ProfileRepositoryFileRefDto,
  ProfileRepositoryFileWriteDto,
} from "@corvi/contracts/profile-files";

import { request, type Send } from "./transport.ts";

export type FileOperations<L, R> = {
  readonly files: () => Promise<L>;
  readonly writeFile: (file: ProfileFileWriteDto) => Promise<L>;
  readonly deleteFile: (ref: ProfileFileRefDto) => Promise<L>;
  /** The repository-scope files of one change's checkouts — the Repositories view. */
  readonly repositoryFiles: (changeId: ChangeId) => Promise<R>;
  readonly writeRepositoryFile: (changeId: ChangeId, file: ProfileRepositoryFileWriteDto) => Promise<R>;
  readonly deleteRepositoryFile: (changeId: ChangeId, ref: ProfileRepositoryFileRefDto) => Promise<R>;
};

export const makeFileOperations = <L, R>(
  send: Send,
  options: {
    readonly filesPath: string;
    readonly repositoryPath: (changeId: ChangeId) => string;
    readonly filesSchema: Schema.ConstraintDecoder<L>;
    readonly repositoriesSchema: Schema.ConstraintDecoder<R>;
  },
): FileOperations<L, R> => ({
  files: async () => request(send, "GET", options.filesPath, options.filesSchema),
  writeFile: async (file) => request(send, "PUT", options.filesPath, options.filesSchema, { body: file }),
  deleteFile: async (ref) =>
    request(
      send,
      "DELETE",
      `${options.filesPath}?scope=${ref.scope}${
        ref.workspace ? `&workspace=${encodeURIComponent(ref.workspace)}` : ""
      }&id=${encodeURIComponent(ref.id)}`,
      options.filesSchema,
    ),
  repositoryFiles: async (changeId) =>
    request(send, "GET", options.repositoryPath(changeId), options.repositoriesSchema),
  writeRepositoryFile: async (changeId, file) =>
    request(send, "PUT", options.repositoryPath(changeId), options.repositoriesSchema, {
      body: file,
    }),
  deleteRepositoryFile: async (changeId, ref) =>
    request(
      send,
      "DELETE",
      `${options.repositoryPath(changeId)}?repository=${encodeURIComponent(ref.repository)}&id=${encodeURIComponent(ref.id)}`,
      options.repositoriesSchema,
    ),
});
