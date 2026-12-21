/** Feedback entries: per-workspace issues, improvements and ideas, their images, and turning one
 * into an idea change. */
import {
  FeedbackConvertResultSchema,
  FeedbackDeletedSchema,
  FeedbackEntrySchema,
  FeedbackListSchema,
  FeedbackMergeResultSchema,
  type FeedbackCommentCreateDto,
  type FeedbackConvertBodyDto,
  type FeedbackConvertResultDto,
  type FeedbackCreateDto,
  type FeedbackDeletedDto,
  type FeedbackEntryDto,
  type FeedbackKind,
  type FeedbackListDto,
  type FeedbackMergeResultDto,
  type FeedbackSource,
  type FeedbackStatus,
  type FeedbackUpdateDto,
} from "@corvi/contracts/feedback";

import { request, type RequestOptions, type Send } from "./transport.ts";

/** Which workspace's feedback to reach: named by workspace id (the page) or by a change in that
 * workspace (the CLI and MCP tools). */
export type FeedbackTarget = {
  readonly workspace?: string;
  readonly change?: string;
};

export type FeedbackFilters = {
  readonly status?: FeedbackStatus;
  readonly kind?: FeedbackKind;
  readonly tag?: string;
  readonly source?: FeedbackSource;
  /** Text the entry says somewhere: its id, statement, details, tags or comments. */
  readonly q?: string;
};

const feedbackQuery = (target?: FeedbackTarget, extra?: Record<string, string | undefined>): string => {
  const params = new URLSearchParams();
  if (target?.workspace) params.set("workspace", target.workspace);
  if (target?.change) params.set("change", target.change);
  for (const [key, value] of Object.entries(extra ?? {})) {
    if (value) params.set(key, value);
  }
  const encoded = params.toString();
  return encoded ? `?${encoded}` : "";
};

const entryPath = (id: string): string => `/feedback/${encodeURIComponent(id)}`;

export interface FeedbackApi {
  readonly list: (
    target?: FeedbackTarget,
    filters?: FeedbackFilters,
    options?: RequestOptions,
  ) => Promise<FeedbackListDto>;
  readonly get: (id: string, target?: FeedbackTarget, options?: RequestOptions) => Promise<FeedbackEntryDto>;
  readonly create: (
    body: FeedbackCreateDto,
    target?: FeedbackTarget,
    options?: RequestOptions,
  ) => Promise<FeedbackEntryDto>;
  readonly update: (
    id: string,
    body: FeedbackUpdateDto,
    target?: FeedbackTarget,
    options?: RequestOptions,
  ) => Promise<FeedbackEntryDto>;
  readonly delete: (
    id: string,
    target?: FeedbackTarget,
    options?: RequestOptions,
  ) => Promise<FeedbackDeletedDto>;
  /** Turn the entry into a change; `body.startAgent` also starts an agent in it on its workflow. */
  readonly convert: (
    id: string,
    body?: FeedbackConvertBodyDto,
    target?: FeedbackTarget,
    options?: RequestOptions,
  ) => Promise<FeedbackConvertResultDto>;
  /** Merge `sources` into the entry `id`: it takes in their content, and they become done. */
  readonly merge: (
    id: string,
    sources: readonly string[],
    target?: FeedbackTarget,
    options?: RequestOptions,
  ) => Promise<FeedbackMergeResultDto>;
  readonly comment: (
    id: string,
    body: FeedbackCommentCreateDto,
    target?: FeedbackTarget,
    options?: RequestOptions,
  ) => Promise<FeedbackEntryDto>;
  readonly deleteComment: (
    id: string,
    commentId: string,
    target?: FeedbackTarget,
    options?: RequestOptions,
  ) => Promise<FeedbackEntryDto>;
  readonly uploadImage: (
    id: string,
    name: string,
    bytes: Blob,
    target?: FeedbackTarget,
    options?: RequestOptions,
  ) => Promise<FeedbackEntryDto>;
  readonly deleteImage: (
    id: string,
    name: string,
    target?: FeedbackTarget,
    options?: RequestOptions,
  ) => Promise<FeedbackEntryDto>;
}

export const makeFeedbackApi = (send: Send): FeedbackApi => ({
  list: (target, filters, options) =>
    request(
      send,
      "GET",
      `/feedback${feedbackQuery(target, {
        status: filters?.status,
        kind: filters?.kind,
        tag: filters?.tag,
        source: filters?.source,
        q: filters?.q,
      })}`,
      FeedbackListSchema,
      options,
    ),
  get: (id, target, options) =>
    request(send, "GET", `${entryPath(id)}${feedbackQuery(target)}`, FeedbackEntrySchema, options),
  create: (body, target, options) =>
    request(send, "POST", `/feedback${feedbackQuery(target)}`, FeedbackEntrySchema, { ...options, body }),
  update: (id, body, target, options) =>
    request(send, "PATCH", `${entryPath(id)}${feedbackQuery(target)}`, FeedbackEntrySchema, {
      ...options,
      body,
    }),
  delete: (id, target, options) =>
    request(send, "DELETE", `${entryPath(id)}${feedbackQuery(target)}`, FeedbackDeletedSchema, options),
  convert: (id, body, target, options) =>
    request(send, "POST", `${entryPath(id)}/convert${feedbackQuery(target)}`, FeedbackConvertResultSchema, {
      ...options,
      body,
    }),
  merge: (id, sources, target, options) =>
    request(send, "POST", `${entryPath(id)}/merge${feedbackQuery(target)}`, FeedbackMergeResultSchema, {
      ...options,
      body: { sources },
    }),
  comment: (id, body, target, options) =>
    request(send, "POST", `${entryPath(id)}/comments${feedbackQuery(target)}`, FeedbackEntrySchema, {
      ...options,
      body,
    }),
  deleteComment: (id, commentId, target, options) =>
    request(
      send,
      "DELETE",
      `${entryPath(id)}/comments/${encodeURIComponent(commentId)}${feedbackQuery(target)}`,
      FeedbackEntrySchema,
      options,
    ),
  uploadImage: (id, name, bytes, target, options) =>
    request(send, "POST", `${entryPath(id)}/images${feedbackQuery(target, { name })}`, FeedbackEntrySchema, {
      ...options,
      bytes,
    }),
  deleteImage: (id, name, target, options) =>
    request(
      send,
      "DELETE",
      `${entryPath(id)}/images/${encodeURIComponent(name)}${feedbackQuery(target)}`,
      FeedbackEntrySchema,
      options,
    ),
});
