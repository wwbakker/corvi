/** The repository browser the wizard and the settings picker share: listing directories, the
 * repositories recent changes used, and the branches a checkout may name. */
import {
  BranchesSchema,
  DirectoryListingSchema,
  RecentRepositoriesSchema,
  type BranchesDto,
  type DirectoryListingDto,
  type DirectoryListingSpec,
  type RecentRepositoriesDto,
} from "@corvi/contracts/api";

import { directoryListingQuery, type RequestOptions, type Send, request } from "./transport.ts";

export interface RepositoriesApi {
  readonly directories: (
    spec: DirectoryListingSpec,
    options?: RequestOptions,
  ) => Promise<DirectoryListingDto>;
  /** The repositories this context's changes used, most recently active change first.
   * `workspace` is the id the answering server knows the context by; undefined is its default
   * one. */
  readonly recent: (workspace?: string, options?: RequestOptions) => Promise<RecentRepositoriesDto>;
  readonly branches: (path: string, options?: RequestOptions) => Promise<BranchesDto>;
}

export const makeRepositoriesApi = (send: Send): RepositoriesApi => ({
  directories: async (spec, options) => {
    const query = directoryListingQuery(spec);
    return request(send, "GET", `/repos${query ? `?${query}` : ""}`, DirectoryListingSchema, options);
  },
  recent: async (workspace, options) =>
    request(
      send,
      "GET",
      `/repos/recent${workspace ? `?workspace=${encodeURIComponent(workspace)}` : ""}`,
      RecentRepositoriesSchema,
      options,
    ),
  branches: async (path, options) =>
    request(send, "GET", `/repos/branches?path=${encodeURIComponent(path)}`, BranchesSchema, options),
});
