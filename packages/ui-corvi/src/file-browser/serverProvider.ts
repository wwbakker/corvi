/**
 * The file API (`client.files` of `@corvi/client`) as a `FileProvider` the browser package reads
 * through. It is built on a source's client, so a remote workspace's roots are asked of that
 * workspace's own server through the gateway, exactly as the local ones are asked of this one.
 */
import { Effect } from "effect";
import type { ClientError, FileApi } from "@corvi/client";
import type { FilePlaced, FileRootRef } from "@corvi/contracts/files";
import {
  FileExistsError,
  FileNotFoundError,
  FileOperationError,
  type FileBrowserError,
  type FileProvider,
} from "@corvi/ui-file-browser/provider";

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
