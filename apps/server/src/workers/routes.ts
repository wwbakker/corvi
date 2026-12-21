/** Where a worker on another machine connects. Its token is a paired device's with the worker
 * role, checked here on every listener: the loopback one asks nobody else for a token, and a
 * worker is still a named machine that can be revoked. */
import type { Server } from "../capabilities/serve.ts";
import { Effect } from "effect";

import { WorkerId } from "@corvi/contracts/runners";
import { runRoute } from "../capabilities/effect/run.ts";
import { guard, json } from "../capabilities/web.ts";
import { giveUpWorker } from "./server/handover.ts";
import { authenticatedWorker, WORKER_CONNECT_PATH } from "../devices/server/index.ts";
import { workerHello, workerIdOf, type WorkerSocket } from "./server/sockets.ts";

export const workersRoutes = guard({
  // Give up a worker that will not return: the changes whose checkouts are on it go on from the
  // copy last handed over to this server. What was done there since is lost, and the page says so
  // before it asks. The worker stays paired.
  "/api/workers/:id/give-up": {
    POST: (req) =>
      runRoute(
        Effect.promise(async () => json({ changes: await giveUpWorker(WorkerId.make(req.params.id)) })),
      ),
  },

  [WORKER_CONNECT_PATH]: (req, srv) => {
    const device = authenticatedWorker(req);
    if (device === undefined) return new Response("unauthorized", { status: 401 });
    if (req.headers.get("upgrade")?.toLowerCase() !== "websocket")
      return new Response("a worker connects with a WebSocket", { status: 426 });
    const hello = workerHello(req);
    if (hello === undefined) return new Response("a worker says what it is as it connects", { status: 400 });
    if ("refused" in hello) return new Response(hello.refused, { status: 409 });
    const data: WorkerSocket = {
      worker: {
        id: workerIdOf(device.id),
        channel: hello.channel,
        // The name it was paired under stands unless it was started with one of its own.
        facts: { ...hello.facts, name: hello.facts.name === "worker" ? device.name : hello.facts.name },
      },
    };
    return (srv as unknown as Server).upgrade(req, { data })
      ? undefined
      : new Response("the upgrade failed", { status: 400 });
  },
});
