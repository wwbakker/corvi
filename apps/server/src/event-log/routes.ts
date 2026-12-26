/** Reading the event log, and following what it notifies of. Nothing is written through here: an event
 * is recorded by what made it happen (`./server/record.ts`). */
import { Effect, Schema } from "effect";

import {
  EVENT_LOG_DEFAULT_LIMIT,
  EVENT_LOG_MAX_LIMIT,
  EventKindSchema,
  type LoggedEventDto,
} from "@corvi/contracts/event-log";
import { BadRequestError, InternalError } from "@corvi/contracts/errors";

import { notices } from "../capabilities/bus.ts";
import { runRoute } from "../capabilities/effect/run.ts";
import { messageOf } from "../capabilities/effect/support.ts";
import { guard, json, workspaceParam } from "../capabilities/web.ts";
import { workspaceById } from "../workspace/server/index.ts";
import { missedNotices } from "./server/missed.ts";
import { eventsDirectory, parseCursor, readEvents, type EventLogQuery } from "./server/store.ts";

const isKind = Schema.is(EventKindSchema);

const queryOf = (req: Request): Effect.Effect<EventLogQuery, BadRequestError> =>
  Effect.gen(function* () {
    const params = new URL(req.url).searchParams;
    const change = params.get("change") ?? undefined;
    // With neither named: the whole server's log.
    const asked = workspaceParam(req);
    const workspace = asked === undefined ? undefined : workspaceById(asked).id;
    const kinds = params.getAll("kind");
    const unknown = kinds.find((kind) => !isKind(kind));
    if (unknown !== undefined) return yield* new BadRequestError({ message: `no event kind "${unknown}"` });
    const limit = Number(params.get("limit") ?? EVENT_LOG_DEFAULT_LIMIT);
    if (!Number.isInteger(limit) || limit < 1 || limit > EVENT_LOG_MAX_LIMIT) {
      return yield* new BadRequestError({
        message: `limit must be a whole number from 1 to ${EVENT_LOG_MAX_LIMIT}`,
      });
    }
    const rawBefore = params.get("before");
    const before = rawBefore === null ? undefined : parseCursor(rawBefore);
    if (rawBefore !== null && before === undefined) {
      return yield* new BadRequestError({ message: "before must be a page's own `older`" });
    }
    return {
      limit,
      ...(before === undefined ? {} : { before }),
      matches: (event: LoggedEventDto) =>
        (change === undefined || event.change === change) &&
        // An event of no workspace is the server's own: every workspace's log shows it.
        (workspace === undefined || event.workspace === undefined || event.workspace === workspace) &&
        (kinds.length === 0 || kinds.includes(event.kind)),
    };
  });

export const eventLogRoutes = guard({
  // The notices as they come, for a device that shows them itself (the phone).
  "/api/notices": {
    GET: (req) => runRoute(notices(req, missedNotices)),
  },

  "/api/event-log": {
    GET: (req) =>
      runRoute(
        Effect.gen(function* () {
          const query = yield* queryOf(req);
          const page = yield* Effect.tryPromise({
            try: () => readEvents(eventsDirectory(), query),
            catch: (error) =>
              new InternalError({ message: `the event log could not be read: ${messageOf(error)}` }),
          });
          return json(page);
        }),
      ),
  },
});
