/**
 * Projects: the long-lived folders of a workspace, their record, their history and their terminals.
 *
 * Every route names its workspace with `?workspace=<id>`, or with `?change=<id>` for an agent in a
 * change, and takes the first workspace without either. A workspace this server does not have is a 404
 * here, not the first one: a project made in the wrong place is a folder somebody has to move.
 */
import { Effect } from "effect";

import { BadRequestError, ConflictError, NotFoundError, type CorviError } from "@corvi/contracts/errors";
import { OpenHarnessWindowSchema } from "@corvi/contracts/harness-profiles";
import { ProjectCreateSchema, ProjectUpdateSchema, type ProjectDto } from "@corvi/contracts/projects";
import { terminalUnavailable } from "@corvi/terminals/node/host-connection";

import type { CommandFailure } from "@corvi/terminals/model";
import { announce } from "../capabilities/bus.ts";
import { runRoute } from "../capabilities/effect/run.ts";
import { bodyAs, guard, json, workspaceParam } from "../capabilities/web.ts";
import { readChange } from "../change/server/index.ts";
import { repositoriesOverShell } from "../change/repositories-layer.ts";
import { workspaceById, workspaceOf, workspaces, type Workspace } from "../workspace/server/index.ts";
import { workspaceHarnessProfiles } from "../harnesses/server/choices.ts";
import { openHarnessWindowIn, projectScope, userLaunchIn } from "../harnesses/server/env.ts";
import { sessionsUnder } from "../harnesses/server/sessions.ts";
import { orchestratorOwner, projectOwner, storeAttachment } from "../terminals/server/index.ts";
import type { TerminalOwner } from "../terminals/server/owner.ts";
import {
  actOnWindows,
  attachTerminal,
  ownerScreen,
  ownerWindows,
  WindowBody,
} from "../terminals/server/owner-terminals.ts";
import { commitProject, projectHistory } from "./server/history.ts";
import { createProject, listProjects, readOpenProject, readProject, updateProject } from "./server/store.ts";

const named = (req: Request): Effect.Effect<Workspace, CorviError> =>
  Effect.gen(function* () {
    const changeId = new URL(req.url).searchParams.get("change")?.trim();
    if (changeId) {
      const change = yield* readChange(changeId);
      if (!change) return yield* new NotFoundError({ message: `no such change: ${changeId}` });
      return workspaceOf(change);
    }
    const id = workspaceParam(req);
    if (id !== undefined && !workspaces().some((workspace) => workspace.id === id))
      return yield* new NotFoundError({ message: `no such workspace: ${id}` });
    return workspaceById(id);
  });

/** The workspace a request acts on. One hosted on another server has its projects there. */
const localWorkspace = (req: Request): Effect.Effect<Workspace, CorviError> =>
  Effect.flatMap(named(req), (workspace) =>
    workspace.remote === undefined
      ? Effect.succeed(workspace)
      : Effect.fail(
          new BadRequestError({
            message: `the workspace ${workspace.id} is hosted on another server: its projects are there`,
          }),
        ),
  );

const inWorkspace = (
  req: Request,
  handle: (workspace: Workspace) => Effect.Effect<Response, CorviError | CommandFailure>,
): Promise<Response> => runRoute(Effect.flatMap(localWorkspace(req), handle));

const detail = (project: ProjectDto, status = 200): Effect.Effect<Response> =>
  Effect.map(projectHistory(project), (history) => json({ ...project, history }, status));

/** What runs in a project, its orchestrator too, would have no page to be seen on once it is archived. */
const refuseOpenWindows = (workspace: string, id: string): Effect.Effect<void, CorviError> =>
  Effect.gen(function* () {
    const orchestrator = yield* ownerWindows(orchestratorOwner(workspace, id));
    if (orchestrator.length > 0)
      return yield* new ConflictError({
        message: "the project's orchestrator is running: stop it, then archive the project",
      });
    const { length } = yield* ownerWindows(projectOwner(workspace, id));
    if (length > 0)
      return yield* new ConflictError({
        message: `${length === 1 ? "a terminal is" : `${length} terminals are`} open in this project: close what is open, then archive it`,
      });
  });

/** The URL path the page opens a project's terminal socket on. */
const projectSocketPath = (workspace: string, project: string): string =>
  `/api/projects/${encodeURIComponent(workspace)}/${encodeURIComponent(project)}/terminal/socket`;

export const projectsRoutes = guard({
  "/api/projects": {
    GET: (req) =>
      inWorkspace(req, (workspace) =>
        Effect.map(listProjects(workspace.id), (projects) => json({ projects })),
      ),
    POST: (req) =>
      inWorkspace(req, (workspace) =>
        Effect.gen(function* () {
          const project = yield* createProject(workspace.id, yield* bodyAs(req, ProjectCreateSchema));
          yield* commitProject(project.path, `Create ${project.title}`).pipe(
            Effect.provide(repositoriesOverShell),
          );
          announce("projects");
          return yield* detail(project, 201);
        }),
      ),
  },

  "/api/projects/:id": {
    GET: (req) =>
      inWorkspace(req, (workspace) => Effect.flatMap(readProject(workspace.id, req.params.id), detail)),
    PATCH: (req) =>
      inWorkspace(req, (workspace) =>
        Effect.gen(function* () {
          const edit = yield* bodyAs(req, ProjectUpdateSchema);
          if (edit.archived === true) yield* refuseOpenWindows(workspace.id, req.params.id);
          const project = yield* updateProject(workspace.id, req.params.id, edit);
          announce("projects");
          return yield* detail(project);
        }),
      ),
  },

  // The project's terminals: a change's tab row, in the project's folder (`owner-terminals.ts`).
  "/api/projects/:id/terminal": {
    GET: (req) =>
      inWorkspace(req, (workspace) =>
        Effect.gen(function* () {
          const { id } = yield* readOpenProject(workspace.id, req.params.id);
          const unavailable = terminalUnavailable();
          if (unavailable) return json({ error: unavailable }, 500);
          return json({ url: projectSocketPath(workspace.id, id) });
        }),
      ),
  },

  // Everything the socket needs is in its path: the pane adds its own query (the size and the session).
  "/api/projects/:workspace/:id/terminal/socket": async (req, srv) => {
    let owner: TerminalOwner;
    try {
      owner = projectOwner(decodeURIComponent(req.params.workspace), decodeURIComponent(req.params.id));
    } catch {
      return json({ error: "the project in the path is not a valid name" }, 400);
    }
    return attachTerminal(req, srv, owner);
  },

  "/api/projects/:id/terminal/windows": {
    GET: (req) =>
      inWorkspace(req, (workspace) =>
        Effect.map(ownerWindows(projectOwner(workspace.id, req.params.id)), json),
      ),
    POST: (req) =>
      inWorkspace(req, (workspace) =>
        Effect.gen(function* () {
          const body = yield* bodyAs(req, WindowBody);
          const project = yield* readOpenProject(workspace.id, req.params.id);
          const scope = projectScope(workspace, project.id, project.path);
          const place = { owner: scope.owner, directory: project.path, shell: userLaunchIn(scope) };
          return json(yield* actOnWindows(place, body));
        }),
      ),
  },

  "/api/projects/:id/terminal/screen": {
    GET: (req) =>
      inWorkspace(req, (workspace) => ownerScreen(req, projectOwner(workspace.id, req.params.id))),
  },

  "/api/projects/:id/terminal/attachments": {
    POST: (req) =>
      inWorkspace(req, (workspace) =>
        Effect.gen(function* () {
          const project = yield* readOpenProject(workspace.id, req.params.id);
          const name = new URL(req.url).searchParams.get("name") ?? "";
          return json({ path: yield* storeAttachment(project.path, name, req.body, { ignored: true }) });
        }),
      ),
  },

  // What the new-terminal dialog offers in a project, and the harness window it opens.
  "/api/projects/:id/harness-profiles": {
    GET: (req) => inWorkspace(req, (workspace) => Effect.map(workspaceHarnessProfiles(workspace), json)),
  },

  "/api/projects/:id/harness-sessions": {
    GET: (req) =>
      inWorkspace(req, (workspace) =>
        Effect.gen(function* () {
          const { path } = yield* readProject(workspace.id, req.params.id);
          return json(yield* sessionsUnder(path));
        }),
      ),
  },

  "/api/projects/:id/harness-window": {
    POST: (req) =>
      inWorkspace(req, (workspace) =>
        Effect.gen(function* () {
          const body = yield* bodyAs(req, OpenHarnessWindowSchema);
          const project = yield* readOpenProject(workspace.id, req.params.id);
          const scope = projectScope(workspace, project.id, project.path);
          const opened = yield* openHarnessWindowIn(scope, body);
          return json({ ...opened, windows: yield* ownerWindows(scope.owner) }, 201);
        }),
      ),
  },
});
