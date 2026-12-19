/**
 * Which of a change's subagents have a live window, and how the others' last windows ended, as the
 * terminal host says.
 *
 * A service, so that every operation that decides on presence says so in its type, and a test can
 * script what a real host only shows when it breaks. A read that fails says nothing about any
 * window: what opens or sets aside something reads `live` itself and handles the failure, and a view
 * or an await reads `seenWindows`, where such a window is unknown.
 */
import { Context, Effect, Layer } from "effect";

import type { CommandFailure } from "@corvi/terminals/model";
import {
  endedSubagents,
  liveSubagents,
  type EndedSubagent,
  type LiveSubagent,
} from "../../terminals/server/index.ts";
import { changeOwner } from "../../terminals/server/owner.ts";

export type Live = LiveSubagent;
export type Ended = EndedSubagent;

export interface SubagentPresenceShape {
  /** The live windows of a change's subagents, by subagent id. A host that is not running has
   * none; one that cannot be read is a failure. */
  readonly live: (changeId: string) => Effect.Effect<ReadonlyMap<string, Live>, CommandFailure>;
  /** How each subagent's last window ended, by subagent id, as far as the host still knows. */
  readonly ended: (changeId: string) => Effect.Effect<ReadonlyMap<string, Ended>, CommandFailure>;
}

export class SubagentPresence extends Context.Service<SubagentPresence, SubagentPresenceShape>()(
  "corvi/SubagentPresence",
) {}

/** Presence as the terminal host has it. */
export const SubagentPresenceLive = Layer.succeed(SubagentPresence, {
  live: (changeId) => liveSubagents(changeOwner(changeId)),
  ended: (changeId) => endedSubagents(changeOwner(changeId)),
});

/** One subagent's window as a read of the host has it: live, gone, or not known because the host
 * could not be read. */
export type SeenWindow =
  | { readonly presence: "attached"; readonly live: Live }
  | { readonly presence: "detached" | "unknown"; readonly live?: undefined };

/** The window of `id` among the live ones a read answered. */
export const windowIn = (windows: ReadonlyMap<string, Live>, id: string): SeenWindow => {
  const live = windows.get(id);
  return live === undefined ? { presence: "detached" } : { presence: "attached", live };
};

/** One read of the host, asked per subagent id. It never fails: a host that cannot be read makes
 * every window unknown. */
export const seenWindows = (
  changeId: string,
): Effect.Effect<(id: string) => SeenWindow, never, SubagentPresence> =>
  Effect.gen(function* () {
    const presence = yield* SubagentPresence;
    return yield* presence.live(changeId).pipe(
      Effect.map(
        (windows) =>
          (id: string): SeenWindow =>
            windowIn(windows, id),
      ),
      Effect.orElseSucceed(() => (): SeenWindow => ({ presence: "unknown" })),
    );
  });

/** How each subagent's last window ended, for a view: a host that cannot be read
 * knows none. */
export const endedBySubagent = (
  changeId: string,
): Effect.Effect<ReadonlyMap<string, Ended>, never, SubagentPresence> =>
  Effect.gen(function* () {
    const presence = yield* SubagentPresence;
    return yield* presence
      .ended(changeId)
      .pipe(Effect.orElseSucceed((): ReadonlyMap<string, Ended> => new Map()));
  });
