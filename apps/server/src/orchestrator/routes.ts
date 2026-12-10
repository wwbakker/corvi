/**
 * The feedback orchestrator's routes: its status, a start, the wait, its settings, and its own
 * pane with the prompt it is sent and the terminal socket.
 *
 * Every route names its workspace with `?workspace=<id>` (the page's selected workspace, or the
 * one the orchestrator's pane carries in its environment), falling back to the first workspace
 * as the feedback routes do. The orchestrator runs on the server that hosts the workspace: a
 * workspace hosted elsewhere is reached through the gateway, never run here.
 */
import { Effect } from "effect";

import { BadRequestError, type CorviError } from "@corvi/contracts/errors";
import { OrchestratorSettingsPatchSchema, OrchestratorStartSchema } from "@corvi/contracts/orchestrator";
import type { TerminalSession, TerminalSocket } from "@corvi/terminals/node/terminal-socket";

import { runRoute, type RouteRunOptions } from "../capabilities/effect/run.ts";
import { bodyAs, guard, json, workspaceParam } from "../capabilities/web.ts";
import { orchestratorOwner } from "../terminals/server/index.ts";
import { openSession } from "../terminals/server/window-session.ts";
import { paneScreen, screenLinesOf } from "../terminals/server/pane-screen.ts";
import { NoTerminalWindowError } from "../terminals/server/windows.ts";
import { workspaceById, type Workspace } from "../workspace/server/index.ts";
import { awaitStatusChange } from "./server/await.ts";
import {
  orchestratorPane,
  startOrchestrator,
  stopOrchestrator,
  submitOrchestratorPrompt,
} from "./server/pane.ts";
import { orchestratorSettings, writeOrchestratorSettings } from "./server/settings.ts";
import { startEntry } from "./server/start.ts";
import { orchestratorStatus } from "./server/status.ts";

/** The workspace a request acts on. One hosted on another server has no orchestrator here. */
const localWorkspace = (req: Request): Effect.Effect<Workspace, BadRequestError> => {
  const workspace = workspaceById(workspaceParam(req));
  return workspace.remote === undefined
    ? Effect.succeed(workspace)
    : Effect.fail(
        new BadRequestError({
          message: `the workspace ${workspace.id} is hosted on another server: its orchestrator runs there`,
        }),
      );
};

const inWorkspace = (
  req: Request,
  handle: (workspace: Workspace) => Effect.Effect<Response, CorviError>,
  options?: RouteRunOptions,
): Promise<Response> => runRoute(Effect.flatMap(localWorkspace(req), handle), options);

export const orchestratorRoutes = guard({
  "/api/orchestrator/status": {
    GET: (req) => inWorkspace(req, (workspace) => Effect.map(orchestratorStatus(workspace), json)),
  },

  "/api/orchestrator/start": {
    POST: (req) =>
      inWorkspace(req, (workspace) =>
        Effect.gen(function* () {
          const body = yield* bodyAs(req, OrchestratorStartSchema);
          return json(yield* startEntry(workspace, body.entry), 201);
        }),
      ),
  },

  // Parked by design: it answers when the status changes, or `timeout` at the horizon. A client
  // that hangs up interrupts the park (`req.signal`) rather than leaving it to the horizon.
  "/api/orchestrator/await": {
    GET: (req) =>
      inWorkspace(
        req,
        (workspace) => {
          const since = new URL(req.url).searchParams.get("since")?.trim();
          return Effect.map(awaitStatusChange(workspace, since ? since : undefined), json);
        },
        { signal: req.signal },
      ),
  },

  // The orchestrator's own pane: whether it runs, starting it, and stopping it.
  "/api/orchestrator/pane": {
    GET: (req) => inWorkspace(req, (workspace) => Effect.map(orchestratorPane(workspace), json)),
    POST: (req) =>
      inWorkspace(req, (workspace) => Effect.map(startOrchestrator(workspace), (pane) => json(pane, 201))),
    DELETE: (req) => inWorkspace(req, (workspace) => Effect.map(stopOrchestrator(workspace), json)),
  },

  // What the orchestrator's pane shows, as text.
  "/api/orchestrator/pane/screen": {
    GET: (req) =>
      inWorkspace(req, (workspace) =>
        Effect.gen(function* () {
          const lines = yield* screenLinesOf(req.url);
          return json(yield* paneScreen(orchestratorOwner(workspace.id), "active", lines));
        }),
      ),
  },

  // The caps, the cooldown and the harness profile, at the workspace's own level.
  "/api/orchestrator/settings": {
    GET: (req) => inWorkspace(req, (workspace) => Effect.succeed(json(orchestratorSettings(workspace)))),
    PATCH: (req) =>
      inWorkspace(req, (workspace) =>
        Effect.gen(function* () {
          const patch = yield* bodyAs(req, OrchestratorSettingsPatchSchema);
          return json(yield* writeOrchestratorSettings(workspace, patch));
        }),
      ),
  },

  // The orchestrator's prompt, typed into its running pane and submitted: the user's to send.
  "/api/orchestrator/pane/prompt": {
    POST: (req) => inWorkspace(req, (workspace) => Effect.map(submitOrchestratorPrompt(workspace), json)),
  },

  // The orchestrator's terminal socket, attached to the window it already has. As for a change's
  // terminal, the session is resolved before the upgrade so a refusal is an HTTP answer, and
  // attaching never starts anything.
  "/api/orchestrator/:workspace/terminal/socket": async (req, srv) => {
    let workspaceId: string;
    try {
      workspaceId = decodeURIComponent(req.params.workspace);
    } catch {
      return json({ error: "the workspace in the path is not a valid name" }, 400);
    }
    const workspace = workspaceById(workspaceId);
    if (workspace.remote !== undefined) {
      return new Response("this workspace's orchestrator runs on another server", { status: 404 });
    }
    const query = new URL(req.url).searchParams;
    const cols = Number(query.get("cols") ?? 80);
    const rows = Number(query.get("rows") ?? 24);
    const sessionId = query.get("session") ?? undefined;
    let session: TerminalSession;
    try {
      session = await openSession(
        orchestratorOwner(workspace.id),
        { cols: cols || 80, rows: rows || 24 },
        sessionId,
      );
    } catch (e) {
      if (e instanceof NoTerminalWindowError) return json({ error: e.message }, 404);
      return json({ error: e instanceof Error ? e.message : String(e) }, 500);
    }
    const data: TerminalSocket = { session };
    const options = { data: data as never, onAbort: () => session.kill() } as never;
    if (srv.upgrade(req, options)) return undefined;
    session.kill(); // the upgrade never happened: nothing else will close the attachment
    return new Response("upgrade failed", { status: 400 });
  },
});
