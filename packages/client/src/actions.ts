/** The actions a change may run. */
import {
  ActionSummarySchema,
  RunActionResultSchema,
  type ActionSummaryDto,
  type RunActionResultDto,
} from "@corvi/contracts/actions";
import type { ChangeId } from "@corvi/contracts/changes";

import { changePath, mutableArray, type Send, request } from "./transport.ts";

export interface ActionsApi {
  readonly list: (changeId: ChangeId) => Promise<readonly ActionSummaryDto[]>;
  readonly run: (changeId: ChangeId, key: string, window?: string) => Promise<RunActionResultDto>;
}

export const makeActionsApi = (send: Send): ActionsApi => {
  const change = changePath;

  return {
    list: async (changeId) =>
      request(send, "GET", `${change(changeId)}/actions`, mutableArray(ActionSummarySchema)),
    run: async (changeId, key, window) =>
      request(send, "POST", `${change(changeId)}/actions`, RunActionResultSchema, { body: { key, window } }),
  };
};
