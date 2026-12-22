/** The worker pools of a workspace: what holds their slots, and what waits for one. */
import { PoolsResponse, type PoolsResponseDto, type QueuedWorkRefDto } from "@corvi/contracts/pools";

import { request, type RequestOptions, type Send } from "./transport.ts";

export interface PoolsApi {
  /** The pools as they are now. The server that hosts the workspace answers. */
  readonly read: (workspace?: string, options?: RequestOptions) => Promise<PoolsResponseDto>;
  /** Start something that waits, whatever its pool holds. Answers the pools after it. */
  readonly startNow: (ref: QueuedWorkRefDto, workspace?: string) => Promise<PoolsResponseDto>;
  /** Take something out of the queue. Answers the pools after it. */
  readonly drop: (ref: QueuedWorkRefDto, workspace?: string) => Promise<PoolsResponseDto>;
}

const query = (workspace: string | undefined): string =>
  workspace === undefined ? "" : `?workspace=${encodeURIComponent(workspace)}`;

export const makePoolsApi = (send: Send): PoolsApi => ({
  read: (workspace, options) => request(send, "GET", `/pools${query(workspace)}`, PoolsResponse, options),
  startNow: ({ kind, change, id }, workspace) =>
    request(send, "POST", `/pools/start-now${query(workspace)}`, PoolsResponse, {
      body: { kind, change, id },
    }),
  drop: ({ kind, change, id }, workspace) =>
    request(send, "POST", `/pools/drop${query(workspace)}`, PoolsResponse, { body: { kind, change, id } }),
});
