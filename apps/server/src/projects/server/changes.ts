/** The changes of a project. A change names its project; the project keeps no list of its own. */
import { Effect } from "effect";

import { readChange } from "../../change/server/index.ts";
import { workspaceOf } from "../../workspace/server/index.ts";
import { readProject } from "./store.ts";

/** The folder of the project a change belongs to. Undefined for a change without one, and for one whose
 * project is gone: there is nothing to read then. */
export const projectFolderOf = (changeId: string): Effect.Effect<string | undefined> =>
  Effect.gen(function* () {
    const change = yield* readChange(changeId);
    if (change?.project === undefined) return undefined;
    return (yield* readProject(workspaceOf(change).id, change.project)).path;
  }).pipe(Effect.orElseSucceed(() => undefined));
