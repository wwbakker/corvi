/** A change's browser tabs: list, open, follow or rename, place, close; and an agent reading one,
 * which a window showing the change answers (`./server/reads.ts`).
 *
 * The routes only decode, call and encode: the rules are `./model.ts`, the file is `./server/store.ts`.
 * Every write that changed something says `browser` on the stream, so the tab row on every page
 * showing the change follows an agent's `browser open` at once. */
import { Effect } from "effect";

import {
  BrowserOpenRequestSchema,
  BrowserPlaceRequestSchema,
  BrowserReadReplySchema,
  BrowserReadRequestSchema,
  BrowserUpdateRequestSchema,
  type BrowserOpenedDto,
} from "@corvi/contracts/browser";

import { InternalError, NotFoundError } from "@corvi/contracts/errors";

import { announce } from "../capabilities/bus.ts";
import { currentDirOf } from "../change/server/index.ts";
import { bodyAs, guard, json, withChange } from "../capabilities/web.ts";
import {
  browserTabsOf,
  closeBrowserTab,
  openBrowserTab,
  placeBrowserTabs,
  updateBrowserTab,
} from "./server/store.ts";
import { answerBrowserRead, pendingBrowserReads, readBrowserTab } from "./server/reads.ts";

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

  "/api/changes/:id/browser/place": {
    POST: (req) =>
      withChange(req.params.id, (change) =>
        Effect.gen(function* () {
          const body = yield* bodyAs(req, BrowserPlaceRequestSchema);
          return json(announced(yield* placeBrowserTabs(change, body.order)));
        }),
      ),
  },

  // The reads waiting for a window, and a window's answer to one. A literal segment wins over a
  // parameter, so `reads` is never taken for a tab's id; only `reads/:request` against `:tab/read`
  // (a request id of `read`) would tie, and the order settles that one.
  "/api/changes/:id/browser/reads": {
    GET: (req) =>
      withChange(req.params.id, (change) => Effect.succeed(json({ reads: pendingBrowserReads(change.id) }))),
  },

  "/api/changes/:id/browser/reads/:request": {
    POST: (req) =>
      withChange(req.params.id, (change) =>
        Effect.gen(function* () {
          const reply = yield* bodyAs(req, BrowserReadReplySchema);
          const taken = yield* answerBrowserRead(change.id, req.params.request, reply);
          return json({ taken });
        }),
      ),
  },

  // An agent reads a tab: a screenshot saved in the change's directory, or the page's text.
  "/api/changes/:id/browser/:tab/read": {
    POST: (req) =>
      withChange(req.params.id, (change) =>
        Effect.gen(function* () {
          const body = yield* bodyAs(req, BrowserReadRequestSchema);
          const { tabs } = yield* browserTabsOf(change);
          if (!tabs.some((tab) => tab.id === req.params.tab)) {
            return yield* new NotFoundError({ message: `${change.id} has no browser tab ${req.params.tab}` });
          }
          const directory = yield* currentDirOf(change.id);
          if (directory === null) {
            return yield* new InternalError({ message: `${change.id}: its directory was not found` });
          }
          const result = yield* readBrowserTab({
            changeId: change.id,
            directory,
            tab: req.params.tab,
            kind: body.kind,
            announce: () => announce("browser-reads"),
          });
          return json(result);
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
