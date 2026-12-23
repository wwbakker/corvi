/** The machines this server runs sessions on: their pools with what runs and what waits, who may use
 * them, and what a person can do with what waits. Where a machine connects is `../workers/routes.ts`. */
import { Effect } from "effect";

import type { CorviError } from "@corvi/contracts/errors";
import {
  AddLinkedMachine,
  AddMachineCommand,
  ServeCorvi,
  SetMachinePools,
  SetMachineWorkspaces,
} from "@corvi/contracts/machines";
import { QueuedWorkRef, type QueuedWorkRefDto } from "@corvi/contracts/pools";
import { WorkerId } from "@corvi/contracts/runners";

import { runRoute } from "../capabilities/effect/run.ts";
import { bodyAs, guard, json } from "../capabilities/web.ts";
import { drop, machinesNow, sharePoolsNow, startNow } from "../pools/server/dispatch.ts";
import { SubagentPresenceLive, type SubagentPresence } from "../subagents/server/presence.ts";
import { giveUpWorker } from "../workers/server/handover.ts";
import { addableMachines, addLinkedMachine, machineCommand } from "./server/adding.ts";
import { serveCorvi, servedCorvi, stopServing } from "./server/serving.ts";
import { setMachinePools, setMachineWorkspaces } from "./server/settings.ts";

/** Do one thing, and answer the machines as they are after it. */
const thenMachines = (act: Effect.Effect<void, CorviError, SubagentPresence>): Promise<Response> =>
  runRoute(act.pipe(Effect.andThen(machinesNow), Effect.map(json), Effect.provide(SubagentPresenceLive)));

const onQueued = (
  req: Request,
  act: (ref: QueuedWorkRefDto) => Effect.Effect<void, CorviError, SubagentPresence>,
): Promise<Response> => thenMachines(Effect.flatMap(bodyAs(req, QueuedWorkRef), act));

export const machinesRoutes = guard({
  "/api/machines": { GET: () => runRoute(Effect.map(machinesNow, json)) },
  // Adding a machine: what there is to add, one whose Corvi is linked, and a command for any other.
  "/api/machines/addable": {
    GET: (req) =>
      runRoute(Effect.map(addableMachines(new URL(req.url).searchParams.get("address") ?? undefined), json)),
  },
  "/api/machines/linked": {
    POST: (req) => thenMachines(Effect.flatMap(bodyAs(req, AddLinkedMachine), addLinkedMachine)),
  },
  "/api/machines/command": {
    POST: (req) => runRoute(Effect.map(Effect.flatMap(bodyAs(req, AddMachineCommand), machineCommand), json)),
  },
  // The other end of adding: another Corvi, let in with its device token, asks this one's machine to run
  // sessions for it. A device token may do anything here already, so this hands out nothing more.
  "/api/worker-service": {
    GET: () => runRoute(Effect.sync(() => json(servedCorvi()))),
    POST: (req) =>
      runRoute(
        // The other Corvi finds this machine's pools as they are here.
        Effect.flatMap(bodyAs(req, ServeCorvi), serveCorvi).pipe(Effect.tap(sharePoolsNow), Effect.map(json)),
      ),
    DELETE: () => runRoute(Effect.map(stopServing(), json)),
  },
  "/api/machines/queue/start-now": { POST: (req) => onQueued(req, startNow) },
  "/api/machines/queue/drop": { POST: (req) => onQueued(req, drop) },
  "/api/machines/:id/pools": {
    PUT: (req) =>
      thenMachines(
        Effect.flatMap(bodyAs(req, SetMachinePools), ({ pools }) =>
          setMachinePools(req.params.id, pools),
        ).pipe(Effect.andThen(sharePoolsNow)),
      ),
  },
  "/api/machines/:id/workspaces": {
    PUT: (req) =>
      thenMachines(
        Effect.flatMap(bodyAs(req, SetMachineWorkspaces), (body) =>
          setMachineWorkspaces(req.params.id, body.workspaces),
        ),
      ),
  },
  // Give up a machine that will not return: the changes whose checkouts are on it go on from the copy
  // last handed over to this server. What was done there since is lost, and the page says so before it
  // asks. The machine stays paired.
  "/api/machines/:id/give-up": {
    POST: (req) =>
      runRoute(
        Effect.promise(async () => json({ changes: await giveUpWorker(WorkerId.make(req.params.id)) })),
      ),
  },
});
