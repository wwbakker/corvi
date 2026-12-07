/** A hand edit of the config file takes effect without a restart.
 *
 * The server read the file at startup and after its own saves only: an edit made in an editor
 * lay unapplied until the next save from the settings page — or was never applied. Nothing in the
 * file can be trusted to announce itself, so the file is looked at: its modification time and
 * size, every two seconds. One `stat` of one small file; a file watcher would need its own care
 * for editors that write by rename, which replaces the watched file. */
import { Effect, Schedule, type Scope } from "effect";

import {
  configFileIntact,
  configFileSignature,
  configPath,
  ownConfigWriteSignature,
} from "../../workspace/server/index.ts";
import { applyConfigFromDisk } from "./settings.ts";

const DEFAULT_INTERVAL_MS = 2000;

/** Look at the file once: apply it when it is a version neither seen before nor written by this
 * server. Returns the version now seen.
 *
 * A file that does not parse reads as "nothing configured" everywhere else, which is right for a
 * first start and wrong here: an editor's half-saved file must not unpair every device and stop
 * the remote listener. Such a version is skipped, and said once; the next version is looked at
 * afresh. */
const look = (seen: string): Effect.Effect<string> =>
  Effect.gen(function* () {
    const now = configFileSignature();
    if (now === seen) return seen;
    // The server's own write: whoever wrote it applied it.
    if (now === ownConfigWriteSignature()) return now;
    if (!(yield* configFileIntact())) {
      console.error(
        `${configPath()} changed on disk but cannot be read as a config file: it is not applied. Fix it and save again.`,
      );
      return now;
    }
    yield* applyConfigFromDisk;
    console.log(`${configPath()} changed on disk: applied.`);
    return now;
  });

/** Follow the config file for as long as the scope lives. `loaded` is the version the server
 * read its configuration from (`configFileSignature()`, taken before that read): the watch starts
 * some time after it, and an edit made in between is still a version nobody applied. Without it
 * the version there when the watch starts counts as the one loaded. */
export const watchConfigFile = (
  options: { readonly loaded?: string; readonly intervalMs?: number } = {},
): Effect.Effect<void, never, Scope.Scope> =>
  Effect.gen(function* () {
    const intervalMs = options.intervalMs ?? DEFAULT_INTERVAL_MS;
    let seen = options.loaded ?? configFileSignature();
    yield* Effect.suspend(() => look(seen)).pipe(
      Effect.tap((now) =>
        Effect.sync(() => {
          seen = now;
        }),
      ),
      // One failed look (a reconcile that dies) must not end the watch.
      Effect.catchCause((cause) =>
        Effect.sync(() => console.error("could not apply the changed config file:", cause)),
      ),
      Effect.repeat(Schedule.spaced(`${intervalMs} millis`)),
      Effect.delay(`${intervalMs} millis`),
      Effect.forkScoped,
    );
  });
