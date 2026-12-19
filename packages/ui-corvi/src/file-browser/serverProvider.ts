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

/** One request, refused in the browser's words. `work` hears the effect's signal, aborted when the
 * effect is interrupted (a listing nobody waits for any more); the reads pass it on, the writes do
 * not, so a write that was sent is heard to the end. */
const call = <A>(
  work: (signal: AbortSignal) => Promise<A>,
  path: string,
  taken = false,
): Effect.Effect<A, FileBrowserError> =>
  // The thunk declares its parameter: Effect hands such a thunk the signal (effect 4, `tryPromise`).
  Effect.tryPromise({ try: (signal) => work(signal), catch: refusal(path, taken) });

/** The revisions a delete is to name, per path: the host's delete question puts what it showed
 * here, and the delete it said yes to sends it, so a file that changed since is not deleted. */
export type DeletionRevisions = Map<string, string>;

/** A file or folder put in another root of the same change: the server moves or copies it, with its
 * mode and whatever it holds, and says where it landed. */
export const putInRoot = (
  api: FileApi,
  verb: "move" | "copy",
  from: { readonly root: FileRootRef; readonly file: string },
  to: { readonly root: FileRootRef; readonly file: string },
): Effect.Effect<FilePlaced, FileBrowserError> =>
  call(() => api[verb](from.root, from.file, to.file, { toRoot: to.root }), to.file, true);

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
        call((signal) => api.list(root, dir, { signal }), dir),
        (listing) => listing.entries,
      ),
    read: (path) =>
      Effect.flatMap(
        call((signal) => api.read(root, path, { signal }), path),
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
