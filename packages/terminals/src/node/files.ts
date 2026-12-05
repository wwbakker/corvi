import { renameSync, unlinkSync, writeFileSync } from "node:fs";

/* The synchronous half of the server's atomic write (`apps/server/src/capabilities/files.ts`,
 * `writeAtomicSync`), without its file mode, which no terminal file needs. Kept here because the
 * session bridge cannot import the application; change both together. */

let tempCounter = 0;

/** Write a file so a reader sees the old content or the new, never a torn one: write a uniquely
 * named temp beside it, then rename over it. Synchronous, for the callers that persist on a tick
 * (screen snapshots). Two writers cannot clobber each other's temp file. */
export const writeAtomicSync = (path: string, data: string | Uint8Array): void => {
  const temp = `${path}.${process.pid}.${tempCounter++}.tmp`;
  try {
    writeFileSync(temp, data);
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
