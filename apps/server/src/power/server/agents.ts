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
import { inRestartGrace, listWindows, projectWindows } from "../../terminals/server/index.ts";
import { agentStates } from "../rule.ts";
import { changeOwner } from "../../terminals/server/owner.ts";
import type { PresentedWindow } from "../../terminals/server/presenter.ts";
import type { ProjectWindows } from "../../terminals/server/window-reads.ts";

/** A project's windows, each labelled with the project: the control lists them among the changes'. The
 * standing agent is left out: picking up feedback, it waits most of the time, and what it started is a
 * change's. */
const namedByProject = ({ project, windows }: ProjectWindows): readonly PresentedWindow[] =>
  windows
    .filter((window) => window.standing === undefined)
    .map((window) => ({ ...window, label: `${project}: ${window.label}` }));

/** Every agent across the machine's local changes and projects: the presented windows plus each change's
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
    // The agent of a project works on its own too.
    const projects = yield* projectWindows();
    const present = agentStates(
      [...perChange.flatMap((entry) => entry.windows), ...projects.flatMap(namedByProject)],
      perChange.flatMap((entry) => entry.subagents),
      { restarting: inRestartGrace(Date.now()) },
    );
    return [...present, ...held];
  });
