/**
 * Which of a change's subagents have a live window, and how the others' last windows ended, as the
 * terminal host says.
 *
 * A service, so that every operation that decides on presence says so in its type, and a test can
 * script what a real host only shows when it breaks. A read that fails says nothing about any
 * window: a decision that opens, sets aside or gives up something reads `live` itself and handles
 * the failure. Only a view folds it to "none" (`liveBySubagent`, `endedBySubagent`).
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

/** The live windows for a view: best-effort, so a host that cannot be read shows none. */
export const liveBySubagent = (
  changeId: string,
): Effect.Effect<ReadonlyMap<string, Live>, never, SubagentPresence> =>
  Effect.gen(function* () {
    const presence = yield* SubagentPresence;
    return yield* presence
      .live(changeId)
      .pipe(Effect.orElseSucceed((): ReadonlyMap<string, Live> => new Map()));
  });

/** How each subagent's last window ended, for a view: best-effort, like `liveBySubagent`. */
export const endedBySubagent = (
  changeId: string,
): Effect.Effect<ReadonlyMap<string, Ended>, never, SubagentPresence> =>
  Effect.gen(function* () {
    const presence = yield* SubagentPresence;
    return yield* presence
      .ended(changeId)
      .pipe(Effect.orElseSucceed((): ReadonlyMap<string, Ended> => new Map()));
  });
