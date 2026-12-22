/** The routes of the change's scripts and prompts: what this change may run, and running one by
 * key.
 *
 * The client names a script or a prompt and never sends its text, so a prompt is pasted and a
 * script runs exactly as the file on disk says, whatever the page last showed. */
import { Effect } from "effect";

import { RunRequestSchema } from "@corvi/contracts/scripts-and-prompts";
import { bodyAs, guard, json, withChange } from "../capabilities/web.ts";
import { listPromptsFor, listScriptsFor, runPromptFor, runScriptFor } from "./server/run.ts";

export const scriptsAndPromptsRoutes = guard({
  "/api/changes/:id/scripts": {
    GET: (req) => withChange(req.params.id, (c) => Effect.map(listScriptsFor(c), json)),
    POST: (req) =>
      withChange(req.params.id, (c) =>
        Effect.gen(function* () {
          const body = yield* bodyAs(req, RunRequestSchema);
          return json(yield* runScriptFor(c, body.key, body.window, body.runner, body.queue === true));
        }),
      ),
  },
  "/api/changes/:id/prompts": {
    GET: (req) => withChange(req.params.id, (c) => Effect.map(listPromptsFor(c), json)),
    POST: (req) =>
      withChange(req.params.id, (c) =>
        Effect.gen(function* () {
          const body = yield* bodyAs(req, RunRequestSchema);
          return json(yield* runPromptFor(c, body.key, body.window));
        }),
      ),
  },
});
