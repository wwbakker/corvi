/**
 * The whole disk as a root of the file browser, for the pickers that may walk it: the repository
 * browser and the settings page's directory picker. It lists directories only, through the
 * directory listing route (`GET /api/repos`), and changes nothing: this is not the file API, whose
 * roots are confined, and it reads no file.
 *
 * The root is `/`: an absolute directory is the path below it (`/home/me` is `home/me`).
 */
import { Effect } from "effect";
import type { CorviClient } from "@corvi/client";
import {
  FileOperationError,
  ReadOnlyError,
  type FileEntry,
  type FileProvider,
} from "@corvi/ui-file-browser/provider";
import { apiClient } from "../../app-root/api.ts";
import { fetchListing } from "./repoListing.ts";

/** A browser path for an absolute directory, and back. */
export const browserPathOf = (absolute: string): string => absolute.replace(/^\/+/, "").replace(/\/+$/, "");
export const absolutePathOf = (path: string): string => `/${path}`;

export type DiskProvider = FileProvider & {
  /** Whether a listed directory is a git repository, as its listing said. */
  readonly isRepository: (path: string) => boolean;
};

/** The disk as the listing route shows it: dot-directories only when `hidden` asks for them. A
 * new value of `hidden` is a new provider, so the browser lists afresh. */
export const diskProvider = (options: {
  readonly hidden: boolean;
  readonly workspace?: string | undefined;
  readonly client?: CorviClient;
}): DiskProvider => {
  const repositories = new Set<string>();
  const refuse = (path: string): Effect.Effect<never, ReadOnlyError> =>
    Effect.fail(new ReadOnlyError({ path }));
  return {
    isRepository: (path) => repositories.has(path),
    list: (dir) =>
      Effect.tryPromise({
        try: () =>
          fetchListing(
            {
              path: absolutePathOf(dir),
              hidden: options.hidden,
              ...(options.workspace === undefined ? {} : { workspace: options.workspace }),
            },
            options.client ?? apiClient,
          ),
        catch: (cause) =>
          new FileOperationError({ message: cause instanceof Error ? cause.message : String(cause) }),
      }).pipe(
        Effect.map((listing) =>
          listing.entries.map((entry): FileEntry => {
            const path = browserPathOf(entry.path);
            if (entry.isRepo) repositories.add(path);
            else repositories.delete(path);
            return { name: entry.name, path, kind: "directory" };
          }),
        ),
      ),
    read: refuse,
    write: refuse,
    create: refuse,
    move: refuse,
    copy: refuse,
    delete: refuse,
  };
};
