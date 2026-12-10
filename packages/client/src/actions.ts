/** The actions a change may run, and the action files that configure them. */
import {
  ActionSummarySchema,
  RunActionResultSchema,
  type ActionSummaryDto,
  type RunActionResultDto,
} from "@corvi/contracts/actions";
import type { ChangeId } from "@corvi/contracts/changes";
import {
  type ProfileFilesResponseDto,
  ProfileFilesResponseSchema,
  type ProfileRepositoryFilesResponseDto,
  ProfileRepositoryFilesResponseSchema,
} from "@corvi/contracts/profile-files";

import { makeFileOperations, type FileOperations } from "./files.ts";
import { changePath, mutableArray, type Send, request } from "./transport.ts";

export interface ActionsApi extends FileOperations<
  ProfileFilesResponseDto,
  ProfileRepositoryFilesResponseDto
> {
  readonly list: (changeId: ChangeId) => Promise<readonly ActionSummaryDto[]>;
  readonly run: (changeId: ChangeId, key: string, window?: string) => Promise<RunActionResultDto>;
}

export const makeActionsApi = (send: Send): ActionsApi => {
  const change = changePath;

  return {
    ...makeFileOperations(send, {
      filesPath: "/actions/files",
      repositoryPath: (changeId) => `${change(changeId)}/action-files`,
      filesSchema: ProfileFilesResponseSchema,
      repositoriesSchema: ProfileRepositoryFilesResponseSchema,
    }),
    list: async (changeId) =>
      request(send, "GET", `${change(changeId)}/actions`, mutableArray(ActionSummarySchema)),
    run: async (changeId, key, window) =>
      request(send, "POST", `${change(changeId)}/actions`, RunActionResultSchema, { body: { key, window } }),
  };
};
