/**
 * The file API (`@corvi/contracts/files`) as the page calls it, and as a `FileProvider` the browser
 * package reads through. Both go over a source's wire client, so a remote workspace's roots are
 * asked of that workspace's own server through the gateway, exactly as the local ones are asked of
 * this one.
 */
import { Effect, Schema } from "effect";
import type { ClientError, WireClient } from "@corvi/client";
import {
  DeletionAssessmentSchema,
  FileContentSchema,
  FileListSchema,
  FilePlacedSchema,
  FileSavedSchema,
  TreeListingSchema,
  rootQuery,
  type DeletionAssessment,
  type FileContent,
  type FileList,
  type FilePlaced,
  type FileRootRef,
  type FileSaved,
  type TreeListing,
} from "@corvi/contracts/files";
import {
  FileExistsError,
  FileNotFoundError,
  FileOperationError,
  type FileBrowserError,
  type FileProvider,
} from "@corvi/ui-file-browser/provider";

export type FileApi = {
  readonly list: (root: FileRootRef, dir: string) => Promise<TreeListing>;
  readonly all: (root: FileRootRef) => Promise<FileList>;
  readonly read: (root: FileRootRef, file: string) => Promise<FileContent>;
  readonly save: (root: FileRootRef, file: string, text: string, baseRevision?: string) => Promise<FileSaved>;
  readonly create: (
    root: FileRootRef,
    file: string,
    kind: "file" | "folder",
    content?: string,
  ) => Promise<FilePlaced>;
  readonly move: (root: FileRootRef, from: string, to: string, git?: boolean) => Promise<FilePlaced>;
  readonly copy: (root: FileRootRef, from: string, to: string) => Promise<FilePlaced>;
  readonly assess: (root: FileRootRef, file: string) => Promise<DeletionAssessment>;
  readonly remove: (root: FileRootRef, file: string, revision: string) => Promise<void>;
};

/** The file API over one source's wire client. `workspace` is the context the request runs as on
 * that server (its git environment), as every route takes it. */
export const fileApi = (wire: WireClient, workspace?: string): FileApi => {
  const query = (root: FileRootRef, extra: Record<string, string> = {}): string => {
    const params = rootQuery(root);
    for (const [key, value] of Object.entries(extra)) params.set(key, value);
    // A workspace root names its workspace already; the context is the same one.
    if (workspace !== undefined && !params.has("workspace")) params.set("workspace", workspace);
    return params.toString();
  };
  const context = workspace === undefined ? "" : `?workspace=${encodeURIComponent(workspace)}`;
  return {
    list: (root, dir) => wire.request("GET", `/files/list?${query(root, { dir })}`, TreeListingSchema),
    all: (root) => wire.request("GET", `/files/all?${query(root)}`, FileListSchema),
    read: (root, file) => wire.request("GET", `/files/read?${query(root, { file })}`, FileContentSchema),
    save: (root, file, text, baseRevision) =>
      wire.request("PUT", `/files/save${context}`, FileSavedSchema, {
        body: { root, file, text, ...(baseRevision === undefined ? {} : { baseRevision }) },
      }),
    create: (root, file, kind, content) =>
      wire.request("POST", `/files/create${context}`, FilePlacedSchema, {
        body: { root, file, kind, ...(content === undefined ? {} : { content }) },
      }),
    move: (root, from, to, git) =>
      wire.request("POST", `/files/move${context}`, FilePlacedSchema, {
        body: { root, from, to, ...(git ? { git } : {}) },
      }),
    copy: (root, from, to) =>
      wire.request("POST", `/files/copy${context}`, FilePlacedSchema, { body: { root, from, to } }),
    assess: (root, file) =>
      wire.request("GET", `/files/deletion?${query(root, { file })}`, DeletionAssessmentSchema),
    remove: async (root, file, revision) => {
      await wire.request("DELETE", `/files?${query(root, { file, revision })}`, Schema.Struct({}));
    },
  };
};

const statusOf = (cause: unknown): number | undefined => (cause as Partial<ClientError> | undefined)?.status;
const messageOf = (cause: unknown): string => (cause instanceof Error ? cause.message : String(cause));

/** A refusal in the browser's words: a path that is taken, one that is not there, or the server's
 * own sentence. */
const refusal =
  (path: string, taken: boolean) =>
  (cause: unknown): FileBrowserError => {
    const status = statusOf(cause);
    if (status === 409 && taken) return new FileExistsError({ path });
    if (status === 404) return new FileNotFoundError({ path });
    return new FileOperationError({ message: messageOf(cause) });
  };

const call = <A>(work: () => Promise<A>, path: string, taken = false): Effect.Effect<A, FileBrowserError> =>
  Effect.tryPromise({ try: work, catch: refusal(path, taken) });

/** The revisions a delete is to name, per path: the host's delete question puts what it showed
 * here, and the delete it said yes to sends it, so a file that changed since is not deleted. */
export type DeletionRevisions = Map<string, string>;

/**
 * One root of the file API as the browser's `FileProvider`. A text file read through it is saved
 * against the revision it was read at; a delete names the revision of the question the host asked
 * (`revisions`), or assesses first when none was asked. `onPlaced` hears where each create, move
 * and copy landed, with the server's note that git ignores it there.
 */
export const serverProvider = (
  api: FileApi,
  root: FileRootRef,
  options: { readonly revisions?: DeletionRevisions; readonly onPlaced?: (placed: FilePlaced) => void } = {},
): FileProvider => {
  const read = new Map<string, string>();
  const revisions = options.revisions ?? new Map<string, string>();
  const placed = (
    effect: Effect.Effect<FilePlaced, FileBrowserError>,
  ): Effect.Effect<void, FileBrowserError> => Effect.map(effect, (where) => void options.onPlaced?.(where));
  return {
    list: (dir) =>
      Effect.map(
        call(() => api.list(root, dir), dir),
        (listing) => listing.entries,
      ),
    read: (path) =>
      Effect.flatMap(
        call(() => api.read(root, path), path),
        (content) => {
          if (content._tag !== "Text") {
            return Effect.fail(new FileOperationError({ message: `${path} is not a text file` }));
          }
          read.set(path, content.revision);
          return Effect.succeed(content.text);
        },
      ),
    write: (path, text) =>
      Effect.map(
        call(() => api.save(root, path, text, read.get(path)), path),
        ({ revision }) => void read.set(path, revision),
      ),
    create: (path, kind, content) =>
      placed(
        call(() => api.create(root, path, kind === "directory" ? "folder" : "file", content), path, true),
      ),
    move: (from, to) => placed(call(() => api.move(root, from, to), to, true)),
    copy: (from, to) => placed(call(() => api.copy(root, from, to), to, true)),
    delete: (path) =>
      call(async () => {
        const revision = revisions.get(path) ?? (await api.assess(root, path)).revision;
        revisions.delete(path);
        await api.remove(root, path, revision);
      }, path),
  };
};
