/** The configuration API (`@corvi/contracts/config-files`) over the file API's roots: what each
 * typed file of a root says and what is wrong with it, what names the files a move takes along,
 * a move that rewrites those names, and every typed file a change sees. The
 * context a request runs as is chosen once, with `within`, as for the file API. */
import {
  ActionsFolderSchema,
  ActionsSplitSchema,
  ConfigIndexSchema,
  ConfigMovedSchema,
  ConfigReferencesSchema,
  type ActionsFolder,
  type ActionsSplit,
  type ConfigIndex,
  type ConfigMoved,
  type ConfigReferences,
} from "@corvi/contracts/config-files";
import { rootQuery, type FileRootRef } from "@corvi/contracts/files";

import { request, type RequestOptions, type Send } from "./transport.ts";

export interface ConfigApi {
  readonly index: (root: FileRootRef, options?: RequestOptions) => Promise<ConfigIndex>;
  /** What a move of `from` to `to` would rewrite; with no `to`, what names the files when they
   * leave the root (each as it reads now, since nothing can follow them). */
  readonly references: (
    root: FileRootRef,
    from: string,
    to?: string,
    options?: RequestOptions,
  ) => Promise<ConfigReferences>;
  /** Move within the root; with `rewrite`, every reference to the moved files is rewritten too. */
  readonly move: (
    root: FileRootRef,
    from: string,
    to: string,
    rewrite: boolean,
    git?: boolean,
  ) => Promise<ConfigMoved>;
  /** Whether a checkout's `.corvi/` still has the old `actions/` folder. */
  readonly actionsFolder: (root: FileRootRef, options?: RequestOptions) => Promise<ActionsFolder>;
  /** Move a checkout's `.corvi/actions/` apart into `scripts/` and `prompts/`. */
  readonly splitActionsFolder: (root: FileRootRef) => Promise<ActionsSplit>;
}

export interface ConfigFilesApi {
  /** The configuration API as the context `workspace` runs it; a workspace root runs as its own. */
  readonly within: (workspace?: string) => ConfigApi;
  /** Every typed file a change sees outside the shipped ones, by key. */
  readonly ofChange: (change: string, options?: RequestOptions) => Promise<ConfigIndex>;
}

export const makeConfigFilesApi = (send: Send): ConfigFilesApi => ({
  within: (within) => {
    const contextOf = (root: FileRootRef): string | undefined =>
      root._tag === "workspace" ? root.workspace : within === "" ? undefined : within;
    const query = (root: FileRootRef, extra: Record<string, string> = {}): string => {
      const params = rootQuery(root);
      for (const [key, value] of Object.entries(extra)) params.set(key, value);
      const context = contextOf(root);
      if (context !== undefined) params.set("workspace", context);
      return params.toString();
    };
    const context = (root: FileRootRef): string => {
      const workspace = contextOf(root);
      return workspace === undefined ? "" : `?workspace=${encodeURIComponent(workspace)}`;
    };
    return {
      index: (root, options) =>
        request(send, "GET", `/config/index?${query(root)}`, ConfigIndexSchema, options),
      references: (root, from, to, options) =>
        request(
          send,
          "GET",
          `/config/references?${query(root, to === undefined ? { from } : { from, to })}`,
          ConfigReferencesSchema,
          options,
        ),
      move: (root, from, to, rewrite, git) =>
        request(send, "POST", `/config/move${context(root)}`, ConfigMovedSchema, {
          body: { root, from, to, rewrite, ...(git ? { git } : {}) },
        }),
      actionsFolder: (root, options) =>
        request(send, "GET", `/config/actions-folder?${query(root)}`, ActionsFolderSchema, options),
      splitActionsFolder: (root) =>
        request(send, "POST", `/config/actions-folder${context(root)}`, ActionsSplitSchema, {
          body: { root },
        }),
    };
  },
  ofChange: (change, options) =>
    request(send, "GET", `/changes/${encodeURIComponent(change)}/config/index`, ConfigIndexSchema, options),
});
