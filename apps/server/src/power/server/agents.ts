/** The machine's own agents, read for the power monitor and the control.
 *
 * Both read this one list, so the countdown waits on exactly what the control shows. A read
 * failure propagates rather than becoming an empty list: the monitor treats a failed read as
 * "not quiet", and an empty list would read as "no agents" and power the machine off.
 *
 * The reads are strict on purpose. The page's best-effort reads (`allWindows`, `listSubagents`)
 * fold a failure into an empty result, which is right for a page but fatal here; this reads the
 * change list once and then `listWindows`/`listSubagentsStrict` per change, so a failure to see
 * an agent skips the tick instead of counting as quiet.
 */
import { Effect } from "effect";

import type { PowerAgent } from "@corvi/contracts/power";

import { isAgentHeld } from "../../change-workflow/server/held-start.ts";
import { listChangesStrict } from "../../change/server/index.ts";
import { listSubagentsStrict } from "../../subagents/server/instances.ts";
import { SubagentPresenceLive } from "../../subagents/server/presence.ts";
import { inRestartGrace, listWindows } from "../../terminals/server/index.ts";
import { agentStates } from "../rule.ts";
import { changeOwner } from "../../terminals/server/owner.ts";

/** Every agent across the machine's local changes: the presented windows plus each change's
 * subagent views, folded by the shared rule. Right after a server start an agent not heard from yet
 * counts as working, so a countdown cannot start on a status the restart forgot. */
export const localAgents = (): Effect.Effect<readonly PowerAgent[], unknown> =>
  Effect.gen(function* () {
    const changes = yield* listChangesStrict();
    const perChange = yield* Effect.forEach(
      changes,
      (change) =>
        Effect.all({
          windows: listWindows(changeOwner(change.id)),
          subagents: listSubagentsStrict(change).pipe(Effect.provide(SubagentPresenceLive)),
        }),
      { concurrency: "unbounded" },
    );
    // An agent waiting for its change's setup has no window yet, and is about to work.
    const held = changes
      .filter((change) => isAgentHeld(change.id))
      .map((change): PowerAgent => ({ label: change.title ?? change.id, working: true }));
    // So has a subagent that waits for a slot of its pool: a machine that powers off never starts it.
    const queued = perChange
      .flatMap((entry) => entry.subagents)
      .filter((subagent) => subagent.queuedAt !== undefined)
      .map((subagent): PowerAgent => ({ label: subagent.label, working: true }));
    const present = agentStates(
      perChange.flatMap((entry) => entry.windows),
      perChange.flatMap((entry) => entry.subagents).filter((subagent) => subagent.queuedAt === undefined),
      { restarting: inRestartGrace(Date.now()) },
    );
    return [...present, ...held, ...queued];
  });
