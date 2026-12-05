/**
 * The orchestrator's wait: park until its status is no longer the one it last read.
 *
 * `since` is the revision of that read. Given, an answer that already differs is returned at
 * once, so nothing that happened between the read and the wait is missed; absent, the wait
 * answers when the status changes from what it is at the call.
 *
 * The status is derived from files and live sessions, with no event to subscribe to (an agent's
 * reporter flips its status with nothing appended anywhere), so the wait re-reads on an interval.
 * At the horizon it answers `timeout`: the cue to check in and wait again.
 */
import { Effect } from "effect";

import type { CorviError } from "@corvi/contracts/errors";
import type { OrchestratorAwaitResultDto } from "@corvi/contracts/orchestrator";

import type { Workspace } from "../../workspace/server/index.ts";
import { orchestratorStatus } from "./status.ts";

/** How long a wait parks before answering `timeout`. Read per call, so a test can shorten it. */
const horizonMs = (): number => Number(process.env.CORVI_ORCHESTRATOR_AWAIT_MS) || 300_000;

/** How often a parked wait re-reads the status. */
const recheckMs = (): number => Number(process.env.CORVI_ORCHESTRATOR_RECHECK_MS) || 2_000;

export const awaitStatusChange = (
  workspace: Workspace,
  since?: string,
): Effect.Effect<OrchestratorAwaitResultDto, CorviError> =>
  Effect.gen(function* () {
    const deadline = Date.now() + horizonMs();
    const first = yield* orchestratorStatus(workspace);
    const base = since ?? first.revision;
    let status = first;
    for (;;) {
      if (status.revision !== base) return { outcome: "changed" as const, status };
      const remaining = deadline - Date.now();
      if (remaining <= 0) return { outcome: "timeout" as const, status };
      yield* Effect.sleep(Math.min(recheckMs(), remaining));
      status = yield* orchestratorStatus(workspace);
    }
  });
