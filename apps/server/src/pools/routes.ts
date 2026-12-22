/** The worker pools of a workspace: what holds their slots, what waits, and the two things a person can
 * do with what waits. */
import { Effect } from "effect";

import { BadRequestError, type CorviError } from "@corvi/contracts/errors";
import { QueuedWorkRef } from "@corvi/contracts/pools";

import { runRoute } from "../capabilities/effect/run.ts";
import { bodyAs, guard, json, workspaceParam } from "../capabilities/web.ts";
import { SubagentPresenceLive, type SubagentPresence } from "../subagents/server/presence.ts";
import { workspaceById, type Workspace } from "../workspace/server/index.ts";
import { drop, poolsOf, startNow } from "./server/dispatch.ts";

/** The workspace a request acts on. One hosted on another server has its pools there. */
const inWorkspace = (
  req: Request,
  handle: (workspace: Workspace) => Effect.Effect<Response, CorviError, SubagentPresence>,
): Promise<Response> =>
  runRoute(
    Effect.gen(function* () {
      const workspace = workspaceById(workspaceParam(req));
      if (workspace.remote !== undefined)
        return yield* new BadRequestError({
          message: `the workspace ${workspace.id} is hosted on another server: its pools are there`,
        });
      return yield* handle(workspace);
    }).pipe(Effect.provide(SubagentPresenceLive)),
  );

/** Do one thing with something that waits, and answer the pools as they are after it. */
const onQueued = (req: Request, act: typeof startNow): Promise<Response> =>
  inWorkspace(req, (workspace) =>
    Effect.gen(function* () {
      yield* act(workspace, yield* bodyAs(req, QueuedWorkRef));
      return json(yield* poolsOf(workspace));
    }),
  );

export const poolsRoutes = guard({
  "/api/pools": {
    GET: (req) => inWorkspace(req, (workspace) => Effect.map(poolsOf(workspace), json)),
  },
  "/api/pools/start-now": { POST: (req) => onQueued(req, startNow) },
  "/api/pools/drop": { POST: (req) => onQueued(req, drop) },
});
