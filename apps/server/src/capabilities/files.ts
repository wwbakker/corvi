/**
 * Files, without a runtime of their own.
 *
 * Uses `node:fs/promises` for file existence, text/JSON reads, and writes.
 *
 * Failure is the caller's: a missing file rejects, exactly as `Bun.file(...).text()` did, and
 * every caller already treats that as "no file" where that is what it means.
 */
import { renameSync, unlinkSync, writeFileSync } from "node:fs";
import { readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";

/** A document's revision: the hash of its text. What an edit is based on, so a write against a
 * text that changed underneath is refused instead of overwriting it. Content, not mtime — a
 * write that changes nothing is not a change. */
export const textRevision = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");

/** Whether a name is one path segment, so a path built from it stays in its folder. */
export const isPathSegment = (name: string): boolean =>
  name !== "" && name !== "." && name !== ".." && !/[/\\\u0000]/.test(name);

export type FileHandle = {
  exists: () => Promise<boolean>;
  text: () => Promise<string>;
  json: <T>() => Promise<T>;
};

export const file = (path: string): FileHandle => ({
  exists: async (): Promise<boolean> =>
    await stat(path).then(
      () => true,
      () => false,
    ),
  text: (): Promise<string> => readFile(path, "utf8"),
  json: async <T>(): Promise<T> => JSON.parse(await readFile(path, "utf8")) as T,
});

export const write = async (path: string, data: string | Uint8Array): Promise<void> => {
  await writeFile(path, data);
};

/** Write a file so a reader never sees it half-written: a temp file beside it, then a rename.
 * The page is read on every request, and more than one server can own the same state directory
 * — a test run beside the running app — so a plain write races its own readers. */
let tempCounter = 0;

/** Write a file atomically: a reader sees the old content or the new one, never a half-written
 * file. Each call gets its own temp name, so two writers in one process cannot clobber each
 * other's temp file between the write and the rename; a failed write cleans its temp up. The
 * optional `mode` applies when the temp file is created, so a secret file is never briefly
 * readable under the process umask before a later chmod. */
export const writeAtomic = async (
  path: string,
  data: string | Uint8Array,
  options?: { readonly mode?: number },
): Promise<void> => {
  const temp = `${path}.${process.pid}.${tempCounter++}.tmp`;
  try {
    await writeFile(temp, data, options?.mode === undefined ? undefined : { mode: options.mode });
    await rename(temp, path);
  } catch (error) {
    await unlink(temp).catch(() => {});
    throw error;
  }
};

/** The synchronous twin of `writeAtomic`, for the callers that persist on a tick rather than a
 * request (the window registry, screen snapshots, the published port). Same unique temp name and
 * cleanup, so two writers cannot clobber each other's temp file. */
export const writeAtomicSync = (
  path: string,
  data: string | Uint8Array,
  options?: { readonly mode?: number },
): void => {
  const temp = `${path}.${process.pid}.${tempCounter++}.tmp`;
  try {
    writeFileSync(temp, data, options?.mode === undefined ? undefined : { mode: options.mode });
    renameSync(temp, path);
  } catch (error) {
    try {
      unlinkSync(temp);
    } catch {
      // The temp may not have been created; the original error is the one to report.
    }
    throw error;
  }
};

/** A file as an HTTP response, or null where there is none: the routes that serve a generated
 * or committed asset all want the same "404 unless it is there" behaviour. */
export const fileResponse = async (
  path: string,
  headers: Record<string, string> = {},
): Promise<Response | null> => {
  try {
    return new Response(await readFile(path), { headers });
  } catch {
    return null;
  }
};
