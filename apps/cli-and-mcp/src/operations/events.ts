/** The event log, for whoever looks into what happened: a person debugging, or an agent improving how
 * the work goes. */
import { Schema } from "effect";

import {
  EVENT_KINDS,
  EVENT_LOG_MAX_LIMIT,
  EventKindSchema,
  type LoggedEventDto,
} from "@corvi/contracts/event-log";

import { done, ownWorkspace } from "./shared.ts";
import { operation } from "./types.ts";

const isKind = Schema.is(EventKindSchema);

const line = (event: LoggedEventDto): string =>
  [
    event.at,
    event.kind,
    event.change ?? event.project ?? "-",
    event.detail === undefined ? event.title : `${event.title}: ${event.detail}`,
  ]
    // One event is one line, whatever an agent wrote.
    .map((part) => part.replace(/\s+/g, " "))
    .join("\t");

export const eventsList = operation({
  name: "events.list",
  cliPath: ["events", "list"],
  audience: { agent: "setup" },
  summary: "what happened, newest first: agents, terminals, changes, workflows, questions and feedback",
  scope: "global",
  parameters: Schema.Struct({
    kind: Schema.optionalKey(Schema.Array(Schema.String)).annotate({
      description: `only these kinds of event (${EVENT_KINDS.join(", ")})`,
    }),
    limit: Schema.optionalKey(Schema.Int).annotate({
      description: `how many events at most, up to ${EVENT_LOG_MAX_LIMIT}`,
    }),
    everything: Schema.optionalKey(Schema.Boolean).annotate({
      description: "true for every change's events, not only this one's",
    }),
  }),
  check: ({ kind, limit }, name) => {
    const unknown = kind?.find((one) => !isKind(one));
    if (unknown !== undefined)
      return `${name("kind")}: no event kind "${unknown}" (${EVENT_KINDS.join(", ")})`;
    return limit !== undefined && (limit < 1 || limit > EVENT_LOG_MAX_LIMIT)
      ? `${name("limit")} must be from 1 to ${EVENT_LOG_MAX_LIMIT}`
      : undefined;
  },
  run: async ({ client, role }, { kind, limit, everything }) => {
    const workspace = ownWorkspace(role);
    const page = await client.eventLog.list({
      ...(role.role === "change" && everything !== true ? { change: role.changeId } : {}),
      ...(workspace !== undefined && everything !== true ? { workspace } : {}),
      ...(kind === undefined ? {} : { kinds: kind.filter(isKind) }),
      ...(limit === undefined ? {} : { limit }),
    });
    return done(page, page.events.length === 0 ? "no events" : page.events.map(line).join("\n"));
  },
});

export const EVENT_OPERATIONS = [eventsList] as const;
