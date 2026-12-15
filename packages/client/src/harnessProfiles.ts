/** Harnesses: the resolved views a change gets, the choices a selector offers, and the
 * new-terminal dialog's harness window. */
import {
  HarnessCatalogResponseSchema,
  HarnessProfileChoicesResponseSchema,
  HarnessProfileListResponseSchema,
  HarnessWindowResponseSchema,
  type HarnessCatalogResponseDto,
  type HarnessProfileChoicesResponseDto,
  type HarnessProfileListResponseDto,
  type HarnessWindowResponseDto,
  type OpenHarnessWindowDto,
} from "@corvi/contracts/harness-profiles";
import type { ChangeId } from "@corvi/contracts/changes";
import { HarnessSessionListSchema, type HarnessSessionDto } from "@corvi/contracts/transcripts";

import { changePath, request, type RequestOptions, type Send } from "./transport.ts";

export interface HarnessProfilesApi {
  /** Every harness the server has, whether each can be offered on its machine, and which is the
   * default: in one workspace's settings, else in the global ones. */
  readonly harnesses: (
    query?: { readonly workspace?: string },
    options?: RequestOptions,
  ) => Promise<HarnessCatalogResponseDto>;
  /** Every harness this change can use, its resolved view, and the change's selection. */
  readonly list: (changeId: ChangeId, options?: RequestOptions) => Promise<HarnessProfileListResponseDto>;
  /** The one harness profile a reference names (a key, a path or a name), with its view; refused
   * when it names none or several. */
  readonly show: (changeId: ChangeId, reference: string) => Promise<HarnessProfileListResponseDto>;
  /** The change's harness profiles without resolved views, for selectors and dialogs. */
  readonly summaries: (
    changeId: ChangeId,
    options?: RequestOptions,
  ) => Promise<HarnessProfileListResponseDto>;
  /** The harness profiles a scope or wizard selection can choose from — no resolved views. */
  readonly choices: (
    query: {
      readonly workspace?: string;
      readonly repositories?: readonly string[];
      /** Repositories whose checkout will be a fresh worktree: only tracked harness profile files. */
      readonly trackedRepositories?: readonly string[];
    },
    options?: RequestOptions,
  ) => Promise<HarnessProfileChoicesResponseDto>;
  /** The sessions an agent ran in the change that a harness window can resume, newest first. */
  readonly sessions: (changeId: ChangeId, options?: RequestOptions) => Promise<readonly HarnessSessionDto[]>;
  /** Start a harness profile's program in a new window, or resume one of `sessions` in it. */
  readonly openWindow: (changeId: ChangeId, body: OpenHarnessWindowDto) => Promise<HarnessWindowResponseDto>;
}

export const makeHarnessProfilesApi = (send: Send): HarnessProfilesApi => ({
  harnesses: async (query = {}, options) =>
    request(
      send,
      "GET",
      query.workspace === undefined
        ? "/harnesses"
        : `/harnesses?workspace=${encodeURIComponent(query.workspace)}`,
      HarnessCatalogResponseSchema,
      options,
    ),
  list: async (changeId, options) =>
    request(
      send,
      "GET",
      `${changePath(changeId)}/harness-profiles`,
      HarnessProfileListResponseSchema,
      options,
    ),
  show: async (changeId, reference) =>
    request(
      send,
      "GET",
      `${changePath(changeId)}/harness-profiles?${new URLSearchParams({ reference }).toString()}`,
      HarnessProfileListResponseSchema,
    ),
  sessions: async (changeId, options) =>
    request(send, "GET", `${changePath(changeId)}/harness-sessions`, HarnessSessionListSchema, options),
  summaries: async (changeId, options) =>
    request(
      send,
      "GET",
      `${changePath(changeId)}/harness-profiles?views=0`,
      HarnessProfileListResponseSchema,
      options,
    ),
  choices: async (query, options) => {
    const params = new URLSearchParams();
    if (query.workspace !== undefined) params.set("workspace", query.workspace);
    for (const repository of query.repositories ?? []) params.append("repository", repository);
    for (const repository of query.trackedRepositories ?? []) {
      params.append("trackedRepository", repository);
    }
    return request(
      send,
      "GET",
      `/harness-profiles${params.size > 0 ? `?${params.toString()}` : ""}`,
      HarnessProfileChoicesResponseSchema,
      options,
    );
  },
  openWindow: async (changeId, body) =>
    request(send, "POST", `${changePath(changeId)}/harness-window`, HarnessWindowResponseSchema, {
      body,
    }),
});
