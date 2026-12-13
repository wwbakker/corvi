/** A change's browser tabs: the web pages kept beside its terminal windows. */
import type { ChangeId } from "@corvi/contracts/changes";
import { Schema } from "effect";
import {
  BrowserOpenedSchema,
  BrowserPendingReadsSchema,
  BrowserReadResultSchema,
  BrowserTabSchema,
  ChangeBrowserTabsSchema,
  type BrowserOpenedDto,
  type BrowserPendingReadsDto,
  type BrowserPlacementDto,
  type BrowserReadKind,
  type BrowserReadReplyDto,
  type BrowserReadResultDto,
  type BrowserTabDto,
  type BrowserUpdateRequestDto,
  type ChangeBrowserTabsDto,
} from "@corvi/contracts/browser";

import { changePath, request, type RequestOptions, type Send } from "./transport.ts";

export interface BrowserApi {
  readonly list: (changeId: ChangeId, options?: RequestOptions) => Promise<ChangeBrowserTabsDto>;
  /** Open a tab at the row's end. Not idempotent: a retry opens another. */
  readonly open: (changeId: ChangeId, url: string, options?: RequestOptions) => Promise<BrowserOpenedDto>;
  /** Follow a tab's page (its address and title), or name it; an empty name clears it. */
  readonly update: (
    changeId: ChangeId,
    tab: string,
    change: BrowserUpdateRequestDto,
    options?: RequestOptions,
  ) => Promise<BrowserTabDto>;
  /** Place tabs among the change's windows: the listed ones in this order, each after the window it
   * names (`null`: before the first; absent: after every window). Tabs not listed keep their place
   * after them. */
  readonly place: (
    changeId: ChangeId,
    order: readonly BrowserPlacementDto[],
    options?: RequestOptions,
  ) => Promise<ChangeBrowserTabsDto>;
  readonly close: (
    changeId: ChangeId,
    tab: string,
    options?: RequestOptions,
  ) => Promise<ChangeBrowserTabsDto>;
  /** Read a tab's page through a Corvi app window that shows the change: a screenshot saved in the
   * change's directory, or its text. Only pages on this machine's loopback are read. */
  readonly read: (
    changeId: ChangeId,
    tab: string,
    kind: BrowserReadKind,
    options?: RequestOptions,
  ) => Promise<BrowserReadResultDto>;
  /** The reads waiting for a window to answer, for the page. */
  readonly pendingReads: (changeId: ChangeId, options?: RequestOptions) => Promise<BrowserPendingReadsDto>;
  /** A window's answer to one read; whether it was the one taken. */
  readonly answerRead: (
    changeId: ChangeId,
    request: string,
    reply: BrowserReadReplyDto,
    options?: RequestOptions,
  ) => Promise<{ readonly taken: boolean }>;
}

const AnsweredSchema = Schema.Struct({ taken: Schema.Boolean });

const tabPath = (changeId: ChangeId, tab: string): string =>
  `${changePath(changeId)}/browser/${encodeURIComponent(tab)}`;

export const makeBrowserApi = (send: Send): BrowserApi => ({
  list: (changeId, options) =>
    request(send, "GET", `${changePath(changeId)}/browser`, ChangeBrowserTabsSchema, options),
  open: (changeId, url, options) =>
    request(send, "POST", `${changePath(changeId)}/browser`, BrowserOpenedSchema, {
      ...options,
      body: { url },
    }),
  update: (changeId, tab, change, options) =>
    request(send, "PATCH", tabPath(changeId, tab), BrowserTabSchema, { ...options, body: change }),
  place: (changeId, order, options) =>
    request(send, "POST", `${changePath(changeId)}/browser/place`, ChangeBrowserTabsSchema, {
      ...options,
      body: { order },
    }),
  close: (changeId, tab, options) =>
    request(send, "DELETE", tabPath(changeId, tab), ChangeBrowserTabsSchema, options),
  read: (changeId, tab, kind, options) =>
    request(send, "POST", `${tabPath(changeId, tab)}/read`, BrowserReadResultSchema, {
      ...options,
      body: { kind },
    }),
  pendingReads: (changeId, options) =>
    request(send, "GET", `${changePath(changeId)}/browser/reads`, BrowserPendingReadsSchema, options),
  answerRead: (changeId, requestId, reply, options) =>
    request(
      send,
      "POST",
      `${changePath(changeId)}/browser/reads/${encodeURIComponent(requestId)}`,
      AnsweredSchema,
      { ...options, body: reply },
    ),
});
