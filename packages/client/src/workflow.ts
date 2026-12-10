/** A change's workflow, and the workflow template and workflow step files it is built from. */
import {
  ChangeWorkflowResponseSchema,
  WorkflowGuideSchema,
  WorkflowLibrarySchema,
  WorkflowPointersSchema,
  WorkflowSavedSchema,
  type ChangeWorkflowResponseDto,
  type WorkflowActor,
  type WorkflowGuideDto,
  type WorkflowGuidePart,
  type WorkflowLibraryDto,
  type WorkflowOperationDto,
  type WorkflowPointersDto,
  type WorkflowSaveAsRequestDto,
  type WorkflowSavedDto,
} from "@corvi/contracts/change-workflow";
import type { ChangeId } from "@corvi/contracts/changes";
import {
  type ProfileFilesResponseDto,
  ProfileFilesResponseSchema,
  type ProfileRepositoryFilesResponseDto,
  ProfileRepositoryFilesResponseSchema,
} from "@corvi/contracts/profile-files";

import { makeFileOperations, type FileOperations } from "./files.ts";
import { changePath, request, type Send } from "./transport.ts";

export interface WorkflowApi {
  /** The change's workflow: `workflow: null` without one, `problems` when its file does not read. */
  readonly read: (changeId: ChangeId) => Promise<ChangeWorkflowResponseDto>;
  /** One move or edit, applied to the file as it is now. */
  readonly operate: (
    changeId: ChangeId,
    operation: WorkflowOperationDto,
    by: WorkflowActor,
  ) => Promise<ChangeWorkflowResponseDto>;
  /** Replace the whole file; refused (409) when `revision` is not the file's any more. */
  readonly write: (changeId: ChangeId, text: string, revision?: string) => Promise<ChangeWorkflowResponseDto>;
  readonly attach: (
    changeId: ChangeId,
    template: string,
    by?: WorkflowActor,
  ) => Promise<ChangeWorkflowResponseDto>;
  readonly detach: (changeId: ChangeId) => Promise<ChangeWorkflowResponseDto>;
  readonly saveAs: (changeId: ChangeId, request: WorkflowSaveAsRequestDto) => Promise<WorkflowSavedDto>;
  /** What an agent reads: the whole workflow, or the step it is at. */
  readonly guide: (changeId: ChangeId, part: WorkflowGuidePart) => Promise<WorkflowGuideDto>;
  readonly library: (changeId: ChangeId) => Promise<WorkflowLibraryDto>;
  /** Every live change's position, by id. */
  readonly pointers: () => Promise<WorkflowPointersDto>;
  /** The Workflows page's Templates tab's files. */
  readonly templates: FileOperations<ProfileFilesResponseDto, ProfileRepositoryFilesResponseDto>;
  /** The Workflows page's Steps tab's files. */
  readonly steps: FileOperations<ProfileFilesResponseDto, ProfileRepositoryFilesResponseDto>;
}

export const makeWorkflowApi = (send: Send): WorkflowApi => {
  const workflow = (changeId: ChangeId): string => `${changePath(changeId)}/workflow`;
  return {
    read: async (changeId) => request(send, "GET", workflow(changeId), ChangeWorkflowResponseSchema),
    operate: async (changeId, operation, by) =>
      request(send, "POST", `${workflow(changeId)}/operations`, ChangeWorkflowResponseSchema, {
        body: { operation, by },
      }),
    write: async (changeId, text, revision) =>
      request(send, "PUT", workflow(changeId), ChangeWorkflowResponseSchema, {
        body: revision === undefined ? { text } : { text, revision },
      }),
    attach: async (changeId, template, by) =>
      request(send, "POST", `${workflow(changeId)}/attach`, ChangeWorkflowResponseSchema, {
        body: by === undefined ? { template } : { template, by },
      }),
    detach: async (changeId) => request(send, "DELETE", workflow(changeId), ChangeWorkflowResponseSchema),
    saveAs: async (changeId, body) =>
      request(send, "POST", `${workflow(changeId)}/save-as`, WorkflowSavedSchema, { body }),
    guide: async (changeId, part) =>
      request(send, "GET", `${workflow(changeId)}/guide?part=${part}`, WorkflowGuideSchema),
    library: async (changeId) => request(send, "GET", `${workflow(changeId)}/library`, WorkflowLibrarySchema),
    pointers: async () => request(send, "GET", "/workflow-pointers", WorkflowPointersSchema),
    templates: makeFileOperations(send, {
      filesPath: "/workflow-templates/files",
      repositoryPath: (changeId) => `${changePath(changeId)}/workflow-template-files`,
      filesSchema: ProfileFilesResponseSchema,
      repositoriesSchema: ProfileRepositoryFilesResponseSchema,
    }),
    steps: makeFileOperations(send, {
      filesPath: "/workflow-steps/files",
      repositoryPath: (changeId) => `${changePath(changeId)}/workflow-step-files`,
      filesSchema: ProfileFilesResponseSchema,
      repositoriesSchema: ProfileRepositoryFilesResponseSchema,
    }),
  };
};
