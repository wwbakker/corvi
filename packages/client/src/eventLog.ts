/** The event log's server API: what happened, newest first. */
import { EventLogPageSchema, type EventKind, type EventLogPageDto } from "@corvi/contracts/event-log";

import { type RequestOptions, type Send, request } from "./transport.ts";

export type EventLogFilter = {
  /** The workspace's id on the server asked; with none, every workspace's events. */
  readonly workspace?: string;
  readonly change?: string;
  /** Only these kinds; with none, every kind. */
  readonly kinds?: readonly EventKind[];
  /** An earlier page's `older`. */
  readonly before?: string;
  readonly limit?: number;
};

export interface EventLogApi {
  readonly list: (filter?: EventLogFilter, options?: RequestOptions) => Promise<EventLogPageDto>;
}

const queryOf = ({ workspace, change, kinds, before, limit }: EventLogFilter): string => {
  const query = new URLSearchParams();
  if (workspace) query.set("workspace", workspace);
  if (change) query.set("change", change);
  for (const kind of kinds ?? []) query.append("kind", kind);
  if (before) query.set("before", before);
  if (limit !== undefined) query.set("limit", String(limit));
  const text = query.toString();
  return text === "" ? "" : `?${text}`;
};

export const makeEventLogApi = (send: Send): EventLogApi => ({
  list: (filter = {}, options) =>
    request(send, "GET", `/event-log${queryOf(filter)}`, EventLogPageSchema, options),
});
