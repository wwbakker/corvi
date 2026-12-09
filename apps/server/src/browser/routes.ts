/** A change's browser tabs: list, open, follow or rename, move, close.
 *
 * The routes only decode, call and encode: the rules are `./model.ts`, the file is `./server/store.ts`.
 * Every write that changed something says `browser` on the stream, so the tab row on every page
 * showing the change follows an agent's `browser open` at once. */
import { Effect } from "effect";

import {
  BrowserMoveRequestSchema,
  BrowserOpenRequestSchema,
  BrowserUpdateRequestSchema,
  type BrowserOpenedDto,
} from "@corvi/contracts/browser";

import { announce } from "../capabilities/bus.ts";
import { bodyAs, guard, json, withChange } from "../capabilities/web.ts";
import {
  browserTabsOf,
  closeBrowserTab,
  moveBrowserTab,
  openBrowserTab,
  updateBrowserTab,
} from "./server/store.ts";

const announced = <A>(value: A): A => {
  announce("browser");
  return value;
};

export const browserRoutes = guard({
  "/api/changes/:id/browser": {
    GET: (req) => withChange(req.params.id, (change) => Effect.map(browserTabsOf(change), json)),
    // A tab at the row's end. Whoever opened it decides whether to show it: the page selects the
    // one it opened, an agent's lands without taking anyone's screen.
    POST: (req) =>
      withChange(req.params.id, (change) =>
        Effect.gen(function* () {
          const body = yield* bodyAs(req, BrowserOpenRequestSchema);
          const opened: BrowserOpenedDto = yield* openBrowserTab(change, body.url);
          return json(announced(opened), 201);
        }),
      ),
  },

  "/api/changes/:id/browser/move": {
    POST: (req) =>
      withChange(req.params.id, (change) =>
        Effect.gen(function* () {
          const body = yield* bodyAs(req, BrowserMoveRequestSchema);
          return json(announced(yield* moveBrowserTab(change, body.from, body.to)));
        }),
      ),
  },

  "/api/changes/:id/browser/:tab": {
    // The page reports each navigation and the page's title; the user renames. Only a change is
    // news: a reload that stays put is not announced.
    PATCH: (req) =>
      withChange(req.params.id, (change) =>
        Effect.gen(function* () {
          const body = yield* bodyAs(req, BrowserUpdateRequestSchema);
          const { tab, changed } = yield* updateBrowserTab(change, req.params.tab, body);
          if (changed) announce("browser");
          return json(tab);
        }),
      ),
    DELETE: (req) =>
      withChange(req.params.id, (change) =>
        Effect.map(closeBrowserTab(change, req.params.tab), (view) => json(announced(view))),
      ),
  },
});
