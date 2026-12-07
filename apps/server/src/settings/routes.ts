import { Effect } from "effect";
import { runRoute } from "../capabilities/effect/run.ts";
import { guard } from "../capabilities/web.ts";
import { announce } from "../capabilities/bus.ts";
import { settingsView, writeSettings } from "./server/index.ts";
import { ConfigFile } from "../workspace/server/schema.ts";
import { bodyAs, json } from "../capabilities/web.ts";

export const settingsRoutes = guard({
  // The settings file, read and written from the page. Writing puts them into effect at once:
  // the config object every module holds is refilled rather than replaced.
  "/api/settings": {
    GET: () => runRoute(Effect.map(settingsView, json)),
    PUT: (req) =>
      runRoute(
        Effect.gen(function* () {
          const view = yield* writeSettings(yield* bodyAs(req, ConfigFile));
          // The orchestrator's caps and cooldown are settings too: its wait and its tab re-read on
          // the Feedback page's event, as they do for the tab's own write.
          yield* Effect.sync(() => announce("feedback"));
          return json(view);
        }),
      ),
  },
});
