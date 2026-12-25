/** The terminals that ended, found in the list of sessions the terminal host keeps.
 *
 * The host retains its last ended sessions with how and when they ended, so a look now and then
 * misses none of them, and also finds what ended while this server was down. An ended session's
 * event is named after the session, so it is recorded once, whichever server or run finds it. */
import { Effect, Schedule } from "effect";

import { hostClient, hostRunning } from "@corvi/terminals/node/host-connection";
import type { SessionInfo } from "@corvi/terminal-host/protocol";

import { ownerOfKey, sessionOwnerKey } from "../../terminals/server/owner.ts";
import { isClosedSession } from "../../terminals/server/window-env.ts";
import { recordEvent, type EventToRecord } from "./record.ts";
import { SCRIPT_METADATA, terminalName } from "./terminal-name.ts";
import { eventDays, eventsDirectory, pruneEvents, recordedIds } from "./store.ts";

const endedId = (session: SessionInfo): string => `ended:${session.id}#${session.incarnation}`;

const howItEnded = ({ id, exitCode, signal }: SessionInfo): string => {
  // A shell that is hung up exits with a code of its own, which is no failure.
  if (isClosedSession(id)) return "was closed";
  if ((signal ?? 0) > 0) return "was stopped";
  if (exitCode === undefined) return "ended";
  return exitCode === 0 ? "ended" : `ended with exit code ${exitCode}`;
};

/** The event of an ended session; undefined for one that lives, or that belongs to nobody. */
export const endedEvent = (session: SessionInfo): EventToRecord | undefined => {
  const key = sessionOwnerKey(session);
  if (session.alive || key === undefined) return undefined;
  const owner = ownerOfKey(key);
  const metadata = session.metadata ?? {};
  return {
    id: endedId(session),
    ...(session.exitedAt === undefined ? {} : { at: session.exitedAt }),
    kind: metadata[SCRIPT_METADATA] === undefined ? "terminal.ended" : "script.ended",
    ...(owner.role === "change" ? { change: owner.changeId } : { workspace: owner.workspace }),
    window: metadata.window ?? session.id,
    title: `${terminalName(metadata)} ${howItEnded(session)}`,
  };
};

/** One look: record the ended sessions `known` does not hold, and add them to it. */
export const recordEnded = (sessions: readonly SessionInfo[], known: Set<string>): void => {
  for (const session of sessions) {
    const event = known.has(endedId(session)) ? undefined : endedEvent(session);
    if (event === undefined) continue;
    known.add(endedId(session));
    recordEvent(event);
  }
};

const listSessions = async (): Promise<readonly SessionInfo[]> =>
  hostRunning() ? await (await hostClient()).list() : [];

/** The ended sessions a server starting now has nothing to record for: those the log already holds.
 * With no log yet, every session that ended before it is history it never saw, not news. */
export const alreadyRecorded = async (
  directory: string,
  list: () => Promise<readonly SessionInfo[]>,
): Promise<Set<string>> => {
  const known = new Set(await recordedIds(directory));
  if ((await eventDays(directory)).length > 0) return known;
  const before = await list().catch(() => []);
  for (const session of before) if (!session.alive) known.add(endedId(session));
  return known;
};

/** The log for as long as the server runs: old days removed, the start recorded, and the ended
 * terminals looked for every few seconds. A look that fails is tried again at the next.
 *
 * `starting` is what happened while the server started. It is recorded here, not where it happened,
 * because the log is read first: one that holds nothing yet is a first run (`alreadyRecorded`). */
export const keepEventLog = (starting: readonly EventToRecord[]): Effect.Effect<void> =>
  Effect.gen(function* () {
    const directory = eventsDirectory();
    const prune = Effect.tryPromise(() => pruneEvents(directory)).pipe(
      Effect.catch((error) => Effect.sync(() => console.error("could not remove old events:", error))),
    );
    // Read before anything is recorded.
    const known = yield* Effect.tryPromise(() => alreadyRecorded(directory, listSessions)).pipe(
      Effect.orElseSucceed(() => new Set<string>()),
    );
    recordEvent({ kind: "server.started", title: "Corvi started" });
    for (const event of starting) recordEvent(event);
    yield* Effect.forkChild(Effect.repeat(prune, Schedule.spaced("1 hour")));
    yield* Effect.tryPromise(listSessions).pipe(
      Effect.map((sessions) => recordEnded(sessions, known)),
      Effect.ignore,
      Effect.repeat(Schedule.spaced("5 seconds")),
    );
  });
