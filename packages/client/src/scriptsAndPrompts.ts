/** The scripts and the prompts a change may run. */
import type { RunnerTargetDto } from "@corvi/contracts/runners";
import {
  PromptSummarySchema,
  RunResultSchema,
  ScriptSummarySchema,
  type PromptSummaryDto,
  type RunResultDto,
  type ScriptSummaryDto,
} from "@corvi/contracts/scripts-and-prompts";
import type { ChangeId } from "@corvi/contracts/changes";

import { changePath, mutableArray, type Send, request } from "./transport.ts";

export interface ScriptsApi {
  readonly list: (changeId: ChangeId) => Promise<readonly ScriptSummaryDto[]>;
  /** `runner`: where a window the script starts is asked to run, over the script's own word. `queue`:
   * it may wait for a slot of its worker pool; without it, it runs now. */
  readonly run: (
    changeId: ChangeId,
    key: string,
    window?: string,
    runner?: RunnerTargetDto,
    queue?: boolean,
  ) => Promise<RunResultDto>;
}

export interface PromptsApi {
  readonly list: (changeId: ChangeId) => Promise<readonly PromptSummaryDto[]>;
  readonly run: (changeId: ChangeId, key: string, window?: string) => Promise<RunResultDto>;
}

export const makeScriptsApi = (send: Send): ScriptsApi => ({
  list: async (changeId) =>
    request(send, "GET", `${changePath(changeId)}/scripts`, mutableArray(ScriptSummarySchema)),
  run: async (changeId, key, window, runner, queue) =>
    request(send, "POST", `${changePath(changeId)}/scripts`, RunResultSchema, {
      body: {
        key,
        window,
        ...(runner === undefined ? {} : { runner }),
        ...(queue === true ? { queue } : {}),
      },
    }),
});

export const makePromptsApi = (send: Send): PromptsApi => ({
  list: async (changeId) =>
    request(send, "GET", `${changePath(changeId)}/prompts`, mutableArray(PromptSummarySchema)),
  run: async (changeId, key, window) =>
    request(send, "POST", `${changePath(changeId)}/prompts`, RunResultSchema, { body: { key, window } }),
});
