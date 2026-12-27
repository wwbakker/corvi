import { realpath } from "node:fs/promises";
import { resolve } from "node:path";
import { Effect } from "effect";

/** Canonical filesystem path for comparing checkouts (resolves symlinks like `/var` -> `/private/var` on
 * macOS, falling back to `path.resolve`). */
export const canonical = (path: string): Effect.Effect<string> =>
  Effect.promise(() => realpath(path).catch(() => resolve(path)));
