/** The event vocabulary shared by the server's bus, the remote-event fan-in, and the page.
 *
 * Local events keep their own names on the wire (`changes`, `windows`, `notify`, `update`). A
 * remote workspace's events are multiplexed onto the same `/api/events` stream under one extra
 * name, `source`, whose payload is this envelope: which workspace it came from, the remote's own
 * event name, and its data. The page listens for `source` and routes by the envelope, so the local
 * stream's shape is unchanged.
 *
 * The names are listed here only: the server's watcher, the fan-in's filter and the page's
 * listeners all derive from these schemas, so a new event is one line.
 */
import { Schema } from "effect";

/** One event name a Corvi server broadcasts about itself, and forwards from a remote. */
export const EventNameSchema = Schema.Literals([
  "changes",
  "windows",
  "notify",
  "update",
  "power",
  "feedback",
  "projects",
  "questions",
  "browser",
  "browser-reads",
  "event-log",
]);
export type EventNameDto = typeof EventNameSchema.Type;

/** Every event the page's one stream carries: the server's own, and the two that exist only between
 * a server and its page — `source`, a remote's event in its envelope, and `availability`, which
 * remotes can be reached. A remote's own two are never forwarded. */
export const StreamEventSchema = Schema.Literals([...EventNameSchema.literals, "source", "availability"]);
export type StreamEventDto = typeof StreamEventSchema.Type;

/** A remote workspace's event as the local page receives it. */
export const SourceEventSchema = Schema.Struct({
  /** The local workspace id the event came from. */
  source: Schema.String,
  event: EventNameSchema,
  /** The remote event's payload (empty for the state events). */
  data: Schema.String,
});
export type SourceEventDto = typeof SourceEventSchema.Type;
