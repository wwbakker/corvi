/**
 * The workspace a request about projects is for.
 *
 * Every route names it with `?workspace=<id>`, or with `?change=<id>` for an agent in a change, and takes
 * the first workspace without either. A workspace this server does not have is a 404 here, not the first
 * one: a project made in the wrong place is a folder somebody has to move.
 */
import { Effect } from "effect";

import { BadRequestError, NotFoundError, type CorviError } from "@corvi/contracts/errors";
import type { CommandFailure } from "@corvi/terminals/model";

import { runRoute } from "../capabilities/effect/run.ts";
import { workspaceParam } from "../capabilities/web.ts";
import { readChange } from "../change/server/index.ts";
import { workspaceById, workspaceOf, workspaces, type Workspace } from "../workspace/server/index.ts";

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

/** Answer a request about a workspace's projects. */
export const inWorkspace = (
  req: Request,
  handle: (workspace: Workspace) => Effect.Effect<Response, CorviError | CommandFailure>,
): Promise<Response> => runRoute(Effect.flatMap(localWorkspace(req), handle));
