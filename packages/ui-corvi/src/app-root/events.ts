import { StreamEventSchema, type EventNameDto, type StreamEventDto } from "@corvi/contracts/events";
import { useCallback, useEffect } from "react";

/**
 * The page's end of `/api/events`: one connection for the whole tab.
 *
 * A hook per subscriber but a single `EventSource`, because the browser allows six connections
 * per origin and the terminal needs one of them. That limit is not theoretical here — it is why
 * the dashboard's widgets are unmounted rather than hidden when a terminal is on screen.
 *
 * `changes` and `windows` carry no data. They say that something changed; what changed is fetched
 * through the usual routes, which are cached on the server. So a missed event costs one
 * refresh rather than a screen that disagrees with the disk. `notify` is the exception: it is
 * about a moment, not a state, and the moment would be gone by the time a fetch came back — so it
 * carries its own JSON. `update` is back to no data: the status route says what is new. `source`
 * carries a remote workspace's event as JSON (`{ source, event, data }`): a subscriber refetches
 * that source (or every source), the same way a local `changes` does. `availability` carries the
 * local server's whole availability map as JSON (`{ instance, revision, availability }`); a
 * subscriber applies it by `(instance, revision)` only for an instance it has established, and
 * treats the empty payload of an `open` re-emit as "re-read the snapshot" rather than parsing it.
 */

type Listener = (data: string) => void;

const listeners = new Map<StreamEventDto, Set<Listener>>();
let source: EventSource | undefined;

function emit(event: StreamEventDto, data: string): void {
  for (const listener of listeners.get(event) ?? []) listener(data);
}

function connect(): EventSource {
  if (source) return source;
  const opened = new EventSource("/api/events");
  for (const event of StreamEventSchema.literals) {
    opened.addEventListener(event, (e) => emit(event, (e as MessageEvent).data ?? ""));
  }
  // EventSource reconnects by itself, and what it missed while it was away is exactly what its
  // subscribers should now go and read. `notify` is deliberately not re-said: it is a moment,
  // and replaying it after a reconnect would announce something that has already happened.
  // `availability` goes first: its owner aborts the remote requests in flight, which would
  // otherwise include the reads the other subscribers start here.
  opened.addEventListener("open", () => {
    emit("availability", "");
    for (const event of listeners.keys()) {
      if (event !== "notify" && event !== "availability") emit(event, "");
    }
  });
  source = opened;
  return opened;
}

/**
 * Run `onChange` whenever the server says this changed. The data is the event's payload, empty
 * for the events that carry none.
 *
 * `onChange` is expected to be stable — a `useCallback` — as it is for every caller here; an
 * identity that changes each render would resubscribe each render.
 */
export function useServerEvent(event: StreamEventDto, onChange: Listener): void {
  useEffect(() => subscribe(event, onChange), [event, onChange]);
}

function subscribe(event: StreamEventDto, listener: Listener): () => void {
  connect();
  const set = listeners.get(event) ?? new Set<Listener>();
  set.add(listener);
  listeners.set(event, set);
  return () => {
    set.delete(listener);
  };
}

/**
 * Run `load` whenever one source says one of these changed: the local server (`""`) says it itself,
 * and a remote workspace's server says it inside a `source` envelope. Also after the stream reconnects,
 * since what was said meanwhile was missed.
 *
 * `events` and `load` are expected to be stable, as `onChange` is above.
 */
export function useSourceEvents(source: string, events: readonly EventNameDto[], load: () => void): void {
  useEffect(() => {
    if (source !== "") return;
    const stops = events.map((event) => subscribe(event, load));
    return () => stops.forEach((stop) => stop());
  }, [source, events, load]);
  useServerEvent(
    "source",
    useCallback(
      (raw: string) => {
        if (source === "") return;
        // The stream reconnected: what this source said meanwhile is not said again.
        if (raw === "") return load();
        try {
          const envelope = JSON.parse(raw) as { source?: string; event?: EventNameDto };
          if (envelope.source === source && envelope.event !== undefined && events.includes(envelope.event))
            load();
        } catch {
          // An envelope that does not parse names no source: nothing to reload.
        }
      },
      [source, events, load],
    ),
  );
}
