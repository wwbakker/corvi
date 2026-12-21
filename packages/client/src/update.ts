/** The app's update: what is new, checking for it, taking it, and switching worktrees. */
import {
  AppUpdateStatusSchema,
  type AppUpdateStatusDto,
  type InstallWorktreeRequestDto,
} from "@corvi/contracts/api";

import { type RequestOptions, type Send, request } from "./transport.ts";

export interface UpdateApi {
  /** What the app knows about updating itself: eligible, what is new, and the update journal.
   * Local reads only — the check runs on its own cadence, or when `check` asks. */
  readonly status: (options?: RequestOptions) => Promise<AppUpdateStatusDto>;
  /** Runs a check now (one fetch), and answers with the fresh status. */
  readonly check: (options?: RequestOptions) => Promise<AppUpdateStatusDto>;
  /** Starts the update and answers at once with the opening status — 202 while the steps run in
   * the background. A page watches the journal (`status().progress`), so a reload shows where
   * the run is. */
  readonly start: (options?: RequestOptions) => Promise<AppUpdateStatusDto>;
  /** Builds and installs the app from a chosen worktree (optionally repointing installed agent
   * extensions), answering at once with the opening status (202 while the steps run). */
  readonly installWorktree: (
    input: InstallWorktreeRequestDto,
    options?: RequestOptions,
  ) => Promise<AppUpdateStatusDto>;
}

export const makeUpdateApi = (send: Send): UpdateApi => ({
  status: async (options) => request(send, "GET", "/app/update", AppUpdateStatusSchema, options),
  check: async (options) => request(send, "POST", "/app/update/check", AppUpdateStatusSchema, options),
  start: async (options) => request(send, "POST", "/app/update", AppUpdateStatusSchema, options),
  installWorktree: async (input, options) =>
    request(send, "POST", "/app/update/install", AppUpdateStatusSchema, { ...options, body: input }),
});
