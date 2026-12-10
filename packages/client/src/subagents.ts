/** The persistent subagents: the profile files that template them, and the instances of a
 * change — their messages, turns and awaits. */
import { Schema } from "effect";

import {
  SubagentInstanceSchema,
  SubagentListResponseSchema,
  SubagentMessageSchema,
  SubagentNextResponseSchema,
  SubagentProfilesResponseSchema,
  SubagentAwaitResponseSchema,
  type SubagentCreateRequestDto,
  type SubagentInstanceDto,
  type SubagentMessageDto,
  type SubagentNextResponseDto,
  type SubagentAwaitResponseDto,
  type SubagentProfilesResponseDto,
  type SubagentSendRequestDto,
  type SubagentTurnRequestDto,
} from "@corvi/contracts/subagents";
import { TerminalScreenSchema, type TerminalScreenDto } from "@corvi/contracts/api";
import type { ChangeId } from "@corvi/contracts/changes";
import {
  type ProfileFilesResponseDto,
  ProfileFilesResponseSchema,
  type ProfileRepositoryFilesResponseDto,
  ProfileRepositoryFilesResponseSchema,
} from "@corvi/contracts/profile-files";

import { makeFileOperations, type FileOperations } from "./files.ts";
import { changePath, type RequestOptions, type Send, request } from "./transport.ts";

export interface SubagentsApi extends FileOperations<
  ProfileFilesResponseDto,
  ProfileRepositoryFilesResponseDto
> {
  /** The profiles this change can run — discovery's resolved keys, the ones `create` takes. */
  readonly profiles: (changeId: ChangeId, options?: RequestOptions) => Promise<SubagentProfilesResponseDto>;
  /** The persistent subagent instances of a change. */
  readonly list: (changeId: ChangeId, options?: RequestOptions) => Promise<SubagentInstanceDto[]>;
  readonly read: (changeId: ChangeId, id: string, options?: RequestOptions) => Promise<SubagentInstanceDto>;
  readonly create: (
    changeId: ChangeId,
    body: SubagentCreateRequestDto,
    idempotencyKey?: string,
  ) => Promise<SubagentInstanceDto>;
  readonly open: (changeId: ChangeId, id: string) => Promise<SubagentInstanceDto>;
  readonly close: (changeId: ChangeId, id: string) => Promise<SubagentInstanceDto>;
  readonly send: (
    changeId: ChangeId,
    id: string,
    body: SubagentSendRequestDto,
    idempotencyKey?: string,
  ) => Promise<SubagentMessageDto>;
  /** The latest reply, or with `turn` the reply that answers that explicit inbound turn (null
   * when none has landed). Read-only: neither form consumes the reply. */
  readonly result: (
    changeId: ChangeId,
    id: string,
    query?: { readonly turn?: number },
    options?: RequestOptions,
  ) => Promise<SubagentMessageDto | null>;
  /** What the subagent's pane shows, or last showed when its window ended, as text; `lines` is how
   * many rows above the screen to include (default 0). */
  readonly screen: (
    changeId: ChangeId,
    id: string,
    query?: { readonly lines?: number },
    options?: RequestOptions,
  ) => Promise<TerminalScreenDto>;
  /** Block until one of the subagents (all of them when `ids` is empty) can be processed, or until
   * the horizon answers `timeout`. Each target answers with its own outcome, carrying the turn it
   * concerns and, when a reply settled it, that reply's number. `turn` waits for one explicit
   * inbound turn instead of each target's latest, and only a single named target accepts it.
   * `waitSeconds` is how long this one request parks (0 answers at once): at most
   * `SUBAGENT_LONG_POLL_SECONDS`, which is also the default, and a longer one is cut to it. A
   * longer wait is several requests (the `subagent await` operation makes them). */
  readonly await: (
    changeId: ChangeId,
    query: {
      readonly ids?: readonly string[];
      readonly all?: boolean;
      readonly turn?: number;
      readonly waitSeconds?: number;
    },
    options?: RequestOptions,
  ) => Promise<SubagentAwaitResponseDto>;
  readonly next: (
    changeId: ChangeId,
    id: string,
    after?: number,
    options?: RequestOptions,
  ) => Promise<SubagentNextResponseDto>;
  readonly turn: (
    changeId: ChangeId,
    id: string,
    body: SubagentTurnRequestDto,
    idempotencyKey?: string,
  ) => Promise<SubagentMessageDto>;
}

export const makeSubagentsApi = (send: Send): SubagentsApi => {
  const change = changePath;
  const instance = (changeId: ChangeId, id: string): string =>
    `${change(changeId)}/subagents/${encodeURIComponent(id)}`;
  // An idempotency key turns a retried write into the same request rather than a second one.
  const keyed = (idempotencyKey?: string): { headers?: Record<string, string> } =>
    idempotencyKey === undefined ? {} : { headers: { "idempotency-key": idempotencyKey } };
  // The explicit turn target, as the `?turn=` the routes read.
  const turnSuffix = (turn?: number): string => (turn === undefined ? "" : `?turn=${turn}`);

  return {
    ...makeFileOperations(send, {
      filesPath: "/subagents/files",
      repositoryPath: (changeId) => `${change(changeId)}/subagent-files`,
      filesSchema: ProfileFilesResponseSchema,
      repositoriesSchema: ProfileRepositoryFilesResponseSchema,
    }),
    list: async (changeId, options) =>
      (await request(send, "GET", `${change(changeId)}/subagents`, SubagentListResponseSchema, options))
        .instances,
    profiles: async (changeId, options) =>
      request(send, "GET", `${change(changeId)}/subagent-profiles`, SubagentProfilesResponseSchema, options),
    read: async (changeId, id, options) =>
      request(send, "GET", instance(changeId, id), SubagentInstanceSchema, options),
    create: async (changeId, body, idempotencyKey) =>
      request(send, "POST", `${change(changeId)}/subagents`, SubagentInstanceSchema, {
        body,
        ...keyed(idempotencyKey),
      }),
    open: async (changeId, id) =>
      request(send, "POST", `${instance(changeId, id)}/open`, SubagentInstanceSchema),
    close: async (changeId, id) =>
      request(send, "POST", `${instance(changeId, id)}/close`, SubagentInstanceSchema),
    send: async (changeId, id, body, idempotencyKey) =>
      request(send, "POST", `${instance(changeId, id)}/messages`, SubagentMessageSchema, {
        body,
        ...keyed(idempotencyKey),
      }),
    result: async (changeId, id, query, options) =>
      request(
        send,
        "GET",
        `${instance(changeId, id)}/result${turnSuffix(query?.turn)}`,
        Schema.NullOr(SubagentMessageSchema),
        options,
      ),
    screen: async (changeId, id, query, options) =>
      request(
        send,
        "GET",
        `${instance(changeId, id)}/screen${query?.lines === undefined ? "" : `?lines=${query.lines}`}`,
        TerminalScreenSchema,
        options,
      ),
    await: async (changeId, query, options) => {
      const params = new URLSearchParams();
      for (const id of query.ids ?? []) params.append("id", id);
      if (query.all === true) params.set("all", "1");
      if (query.turn !== undefined) params.set("turn", String(query.turn));
      if (query.waitSeconds !== undefined) params.set("wait", String(query.waitSeconds));
      const suffix = params.size > 0 ? `?${params.toString()}` : "";
      return request(
        send,
        "GET",
        `${change(changeId)}/subagents/await${suffix}`,
        SubagentAwaitResponseSchema,
        options,
      );
    },
    next: async (changeId, id, after, options) =>
      request(
        send,
        "GET",
        `${instance(changeId, id)}/next${after === undefined ? "" : `?after=${after}`}`,
        SubagentNextResponseSchema,
        options,
      ),
    turn: async (changeId, id, body, idempotencyKey) =>
      request(send, "POST", `${instance(changeId, id)}/turn`, SubagentMessageSchema, {
        body,
        ...keyed(idempotencyKey),
      }),
  };
};
