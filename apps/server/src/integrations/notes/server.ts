import { Effect } from "effect";
import { ExtensionStore } from "../api/capabilities.ts";
import type { RouteError } from "../types.ts";
import type { Change } from "@corvi/changes/record";

/**
 * The notes extension's server half: free text about a change, kept at `extensions/notes/notes.md`
 * through `ExtensionStore`, so the core never touches it.
 */

/** The file the notes live in, relative to the extension's own directory. */
const FILE = "notes.md";

/** The notes for a change; one with none reads as "". */
export const readNotes = (change: Change): Effect.Effect<string, RouteError, ExtensionStore> =>
  Effect.gen(function* () {
    const store = yield* ExtensionStore;
    return yield* store.read(change, FILE).pipe(Effect.catchTag("NotFoundError", () => Effect.succeed("")));
  });

export const writeNotes = (change: Change, text: string): Effect.Effect<void, RouteError, ExtensionStore> =>
  Effect.gen(function* () {
    const store = yield* ExtensionStore;
    yield* store.write(change, FILE, text);
  });
