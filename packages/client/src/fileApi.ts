/** The file API over named roots (`@corvi/contracts/files`): list, read and save, create, move and
 * copy, and assess-then-delete, in a change's folder, one of its checkouts, a workspace's own folder
 * or the shipped files. A root is named in each call; the context a request runs as (its git
 * environment) is chosen once, with `within`. */
import { Schema } from "effect";

import {
  DeletionAssessmentSchema,
  FileContentSchema,
  FileListSchema,
  FilePlacedSchema,
  FileSavedSchema,
  TreeListingSchema,
  rootQuery,
  workspaceOfRoot,
  type DeletionAssessment,
  type FileContent,
  type FileList,
  type FilePlaced,
  type FileRootRef,
  type FileSaved,
  type TreeListing,
} from "@corvi/contracts/files";

import { request, type RequestOptions, type Send } from "./transport.ts";

/** The file API for one context. A read can be called off (`options.signal`); a write, once sent,
 * is heard to the end: aborting its request would not take back what the server did. */
export interface FileApi {
  readonly list: (root: FileRootRef, dir: string, options?: RequestOptions) => Promise<TreeListing>;
  readonly all: (root: FileRootRef, options?: RequestOptions) => Promise<FileList>;
  readonly read: (root: FileRootRef, file: string, options?: RequestOptions) => Promise<FileContent>;
  /** Refused with a 409 when the file changed since `baseRevision` was read. */
  readonly save: (root: FileRootRef, file: string, text: string, baseRevision?: string) => Promise<FileSaved>;
  readonly create: (
    root: FileRootRef,
    file: string,
    kind: "file" | "folder",
    content?: string,
  ) => Promise<FilePlaced>;
  /** With `git`, within a checkout: `git mv`, the rename staged. With `toRoot`, `to` is in that
   * root, which has to be of the same change. */
  readonly move: (
    root: FileRootRef,
    from: string,
    to: string,
    options?: { readonly git?: boolean; readonly toRoot?: FileRootRef },
  ) => Promise<FilePlaced>;
  /** `toRoot` as for `move`. */
  readonly copy: (
    root: FileRootRef,
    from: string,
    to: string,
    options?: { readonly toRoot?: FileRootRef },
  ) => Promise<FilePlaced>;
  /** What deleting `file` would lose, and the revision a delete of it names. */
  readonly assess: (root: FileRootRef, file: string, options?: RequestOptions) => Promise<DeletionAssessment>;
  /** Refused with a 409 when what would be lost is no longer what `revision` assessed. */
  readonly remove: (root: FileRootRef, file: string, revision: string) => Promise<void>;
}

export interface FilesApi {
  /** The file API as the context `workspace` (the answering server's id for it) runs it; its
   * default context when undefined or empty. A workspace root runs as its own workspace. */
  readonly within: (workspace?: string) => FileApi;
}

export const makeFilesApi = (send: Send): FilesApi => ({
  within: (within) => {
    /** The context a request runs as: a workspace root's own workspace, else the one asked for
     * (none when it is empty). The same for every verb, in the query of each. */
    const contextOf = (root: FileRootRef): string | undefined =>
      workspaceOfRoot(root) ?? (within === "" ? undefined : within);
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
      list: (root, dir, options) =>
        request(send, "GET", `/files/list?${query(root, { dir })}`, TreeListingSchema, options),
      all: (root, options) => request(send, "GET", `/files/all?${query(root)}`, FileListSchema, options),
      read: (root, file, options) =>
        request(send, "GET", `/files/read?${query(root, { file })}`, FileContentSchema, options),
      save: (root, file, text, baseRevision) =>
        request(send, "PUT", `/files/save${context(root)}`, FileSavedSchema, {
          body: { root, file, text, ...(baseRevision === undefined ? {} : { baseRevision }) },
        }),
      create: (root, file, kind, content) =>
        request(send, "POST", `/files/create${context(root)}`, FilePlacedSchema, {
          body: { root, file, kind, ...(content === undefined ? {} : { content }) },
        }),
      move: (root, from, to, { git, toRoot } = {}) =>
        request(send, "POST", `/files/move${context(root)}`, FilePlacedSchema, {
          body: { root, from, to, ...(toRoot === undefined ? {} : { toRoot }), ...(git ? { git } : {}) },
        }),
      copy: (root, from, to, { toRoot } = {}) =>
        request(send, "POST", `/files/copy${context(root)}`, FilePlacedSchema, {
          body: { root, from, to, ...(toRoot === undefined ? {} : { toRoot }) },
        }),
      assess: (root, file, options) =>
        request(send, "GET", `/files/deletion?${query(root, { file })}`, DeletionAssessmentSchema, options),
      remove: async (root, file, revision) => {
        await request(send, "DELETE", `/files?${query(root, { file, revision })}`, Schema.Struct({}));
      },
    };
  },
});
