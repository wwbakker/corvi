/** The action menu's routes: what this change may run, and running one by key.
 *
 * Two routes, one rule the plan states twice on purpose: the client names an action and never
 * sends its text, so a prompt is pasted and a command runs exactly as the file on disk says,
 * whatever the page last showed. */
import { Effect } from "effect";

import { RunActionRequestSchema } from "@corvi/contracts/actions";
import {
  ProfileFileRefSchema,
  ProfileFileWriteSchema,
  ProfileRepositoryFileRefSchema,
  ProfileRepositoryFileWriteSchema,
} from "@corvi/contracts/profile-files";
import { bodyAs, guard, json, queryAs, withChange } from "../capabilities/web.ts";
import { runRoute } from "../capabilities/effect/run.ts";
import {
  actionFiles,
  deleteActionFile,
  deleteRepositoryActionFile,
  repositoryActionFiles,
  writeActionFile,
  writeRepositoryActionFile,
} from "./server/files.ts";
import { listActionsFor, runActionFor } from "./server/run.ts";

export const actionsRoutes = guard({
  "/api/changes/:id/actions": {
    GET: (req) => withChange(req.params.id, (c) => Effect.map(listActionsFor(c), json)),
    POST: (req) =>
      withChange(req.params.id, (c) =>
        Effect.gen(function* () {
          const body = yield* bodyAs(req, RunActionRequestSchema);
          return json(yield* runActionFor(c, body.key, body.window));
        }),
      ),
  },

  // The Repositories view's files: one block per checkout, written and deleted like any other
  // scope — the route names the change, the body (or query) names the repository.
  "/api/changes/:id/action-files": {
    GET: (req) => withChange(req.params.id, (change) => Effect.map(repositoryActionFiles(change), json)),
    PUT: (req) =>
      withChange(req.params.id, (change) =>
        Effect.gen(function* () {
          const body = yield* bodyAs(req, ProfileRepositoryFileWriteSchema);
          return json(yield* writeRepositoryActionFile(change, body));
        }),
      ),
    DELETE: (req) =>
      withChange(req.params.id, (change) =>
        Effect.gen(function* () {
          const ref = yield* queryAs(req, ProfileRepositoryFileRefSchema, "repository and id are required");
          return json(yield* deleteRepositoryActionFile(change, ref));
        }),
      ),
  },

  // The Actions page's files: the list with each file's text and its problems, and writing one
  // file at a time. Files are the source of truth — saving an action writes its own file — and
  // anything that is not an action is refused with the reasons rather than saved anyway.
  "/api/actions/files": {
    GET: () => runRoute(Effect.map(actionFiles(), json)),
    PUT: (req) =>
      runRoute(
        Effect.gen(function* () {
          return json(yield* writeActionFile(yield* bodyAs(req, ProfileFileWriteSchema)));
        }),
      ),
    DELETE: (req) =>
      runRoute(
        Effect.gen(function* () {
          const ref = yield* queryAs(req, ProfileFileRefSchema, "scope and id are required");
          return json(yield* deleteActionFile(ref));
        }),
      ),
  },
});
