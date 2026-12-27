/**
 * The feedback orchestrators' routes: one's status, a start, the wait, and its own pane with the prompt
 * it is sent and the terminal socket; and for the whole workspace the overview and the settings.
 *
 * Every route names its workspace with `?workspace=<id>` (the page's, or the one the orchestrator's pane
 * carries in its environment), falling back to the first workspace as the feedback routes do, and what is
 * about one orchestrator its project with `&project=<id>`. An orchestrator runs on the server that hosts
 * the workspace: a workspace hosted elsewhere is reached through the gateway, never run here.
 */
import { Effect } from "effect";

import { BadRequestError, type CorviError } from "@corvi/contracts/errors";
import { OrchestratorSettingsPatchSchema, OrchestratorStartSchema } from "@corvi/contracts/orchestrator";

import { runRoute, type RouteRunOptions } from "../capabilities/effect/run.ts";
import { bodyAs, guard, json, workspaceParam } from "../capabilities/web.ts";
import { orchestratorOwner } from "../terminals/server/index.ts";
import type { TerminalOwner } from "../terminals/server/owner.ts";
import { attachTerminal } from "../terminals/server/owner-terminals.ts";
import { paneScreen, screenLinesOf } from "../terminals/server/pane-screen.ts";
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
import { orchestratorOverview, orchestratorStatus } from "./server/status.ts";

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

/** The same, for one project's orchestrator. */
const inProject = (
  req: Request,
  handle: (workspace: Workspace, project: string) => Effect.Effect<Response, CorviError>,
  options?: RouteRunOptions,
): Promise<Response> =>
  inWorkspace(
    req,
    (workspace) => {
      const project = new URL(req.url).searchParams.get("project")?.trim();
      return project
        ? handle(workspace, project)
        : Effect.fail(
            new BadRequestError({ message: "name the project whose orchestrator it is: ?project=<id>" }),
          );
    },
    options,
  );

export const orchestratorRoutes = guard({
  // Every project's orchestrator of the workspace, and the slots they share.
  "/api/orchestrator/overview": {
    GET: (req) => inWorkspace(req, (workspace) => Effect.map(orchestratorOverview(workspace), json)),
  },

  "/api/orchestrator/status": {
    GET: (req) =>
      inProject(req, (workspace, project) => Effect.map(orchestratorStatus(workspace, project), json)),
  },

  "/api/orchestrator/start": {
    POST: (req) =>
      inProject(req, (workspace, project) =>
        Effect.gen(function* () {
          const body = yield* bodyAs(req, OrchestratorStartSchema);
          return json(yield* startEntry(workspace, project, body.entry), 201);
        }),
      ),
  },

  // Parked by design: it answers when the status changes, or `timeout` at the horizon. A client
  // that hangs up interrupts the park (`req.signal`) rather than leaving it to the horizon.
  "/api/orchestrator/await": {
    GET: (req) =>
      inProject(
        req,
        (workspace, project) => {
          const since = new URL(req.url).searchParams.get("since")?.trim();
          return Effect.map(awaitStatusChange(workspace, project, since ? since : undefined), json);
        },
        { signal: req.signal },
      ),
  },

  // The orchestrator's own pane: whether it runs, starting it, and stopping it.
  "/api/orchestrator/pane": {
    GET: (req) =>
      inProject(req, (workspace, project) => Effect.map(orchestratorPane(workspace, project), json)),
    POST: (req) =>
      inProject(req, (workspace, project) =>
        Effect.map(startOrchestrator(workspace, project), (pane) => json(pane, 201)),
      ),
    DELETE: (req) =>
      inProject(req, (workspace, project) => Effect.map(stopOrchestrator(workspace, project), json)),
  },

  // What the orchestrator's pane shows, as text.
  "/api/orchestrator/pane/screen": {
    GET: (req) =>
      inProject(req, (workspace, project) =>
        Effect.gen(function* () {
          const lines = yield* screenLinesOf(req.url);
          return json(yield* paneScreen(orchestratorOwner(workspace.id, project), "active", lines));
        }),
      ),
  },

  // The caps, the cooldown and the harness profile, at the workspace's own level.
  "/api/orchestrator/settings": {
    GET: (req) => inWorkspace(req, (workspace) => Effect.map(orchestratorSettings(workspace), json)),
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
    POST: (req) =>
      inProject(req, (workspace, project) => Effect.map(submitOrchestratorPrompt(workspace, project), json)),
  },

  // The orchestrator's terminal socket, attached to the window it already has.
  "/api/orchestrator/:workspace/:project/terminal/socket": async (req, srv) => {
    let owner: TerminalOwner;
    try {
      owner = orchestratorOwner(
        decodeURIComponent(req.params.workspace),
        decodeURIComponent(req.params.project),
      );
    } catch {
      return json({ error: "the project in the path is not a valid name" }, 400);
    }
    return attachTerminal(req, srv, owner);
  },
});
