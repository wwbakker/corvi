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
  type WorkflowWaitingAgentRequestDto,
} from "@corvi/contracts/change-workflow";
import type { ChangeId } from "@corvi/contracts/changes";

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
  /** Open the agent that waits for the change's setup now, or drop it. Nothing waiting: no effect. */
  readonly waitingAgent: (
    changeId: ChangeId,
    waiting: WorkflowWaitingAgentRequestDto["waiting"],
  ) => Promise<ChangeWorkflowResponseDto>;
  /** What an agent reads: the whole workflow, or the step it is at. */
  readonly guide: (changeId: ChangeId, part: WorkflowGuidePart) => Promise<WorkflowGuideDto>;
  readonly library: (changeId: ChangeId) => Promise<WorkflowLibraryDto>;
  /** Every live change's position, by id. */
  readonly pointers: () => Promise<WorkflowPointersDto>;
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
    waitingAgent: async (changeId, waiting) =>
      request(send, "POST", `${workflow(changeId)}/agent`, ChangeWorkflowResponseSchema, {
        body: { waiting },
      }),
    guide: async (changeId, part) =>
      request(send, "GET", `${workflow(changeId)}/guide?part=${part}`, WorkflowGuideSchema),
    library: async (changeId) => request(send, "GET", `${workflow(changeId)}/library`, WorkflowLibrarySchema),
    pointers: async () => request(send, "GET", "/workflow-pointers", WorkflowPointersSchema),
  };
};
