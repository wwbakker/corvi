/** A change's browser tabs: the web pages kept beside its terminal windows. */
import type { ChangeId } from "@corvi/contracts/changes";
import {
  BrowserOpenedSchema,
  BrowserTabSchema,
  ChangeBrowserTabsSchema,
  type BrowserOpenedDto,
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
  /** The tab at position `from` takes the place of the one at `to`. */
  readonly move: (
    changeId: ChangeId,
    from: number,
    to: number,
    options?: RequestOptions,
  ) => Promise<ChangeBrowserTabsDto>;
  readonly close: (
    changeId: ChangeId,
    tab: string,
    options?: RequestOptions,
  ) => Promise<ChangeBrowserTabsDto>;
}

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
  move: (changeId, from, to, options) =>
    request(send, "POST", `${changePath(changeId)}/browser/move`, ChangeBrowserTabsSchema, {
      ...options,
      body: { from, to },
    }),
  close: (changeId, tab, options) =>
    request(send, "DELETE", tabPath(changeId, tab), ChangeBrowserTabsSchema, options),
});
