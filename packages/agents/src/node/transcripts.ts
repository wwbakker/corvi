/** The file-system half of agent transcripts: copying the sessions that ran in a change out of
 * every harness's own store, offering them to resume, and reading the copies back.
 *
 * Each store is its harness's (`TranscriptStore`, on its implementation); this layer asks every one
 * it is given, in order. Every store is only read: a copy is a copy, and the harness keeps resuming
 * its own sessions. */
import { readFile, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";
import { Effect, Layer } from "effect";

import type { HarnessSessionDto, TranscriptSummaryDto } from "@corvi/contracts/transcripts";
import {
  AgentTranscripts,
  TranscriptError,
  TranscriptNotFound,
  harnessOfCopy,
  relativeWithin,
  whereOfCopy,
  type CollectedTranscripts,
} from "../transcripts.ts";
import { isWithin } from "../paths.ts";
import type { TranscriptCopies, TranscriptScope, TranscriptStore } from "../harnesses/contract.ts";
import { attempt, entriesOf, isMissing } from "./transcriptFiles.ts";

/** A directory as configured, and as the OS reports it: an agent records the path its process
 * saw, which is the real one when the configured root goes through a symlink. */
const basesOf = (from: string): Effect.Effect<readonly string[]> =>
  Effect.map(attempt("", () => realpath(from)).pipe(Effect.orElseSucceed(() => undefined)), (real) => [
    ...new Set([from, ...(real ? [real] : [])]),
  ]);

const scopeOf = (from: string): Effect.Effect<TranscriptScope> =>
  Effect.map(basesOf(from), (bases) => ({
    bases,
    baseOf: (cwd: string) => bases.find((base) => isWithin(base, cwd)),
  }));

/** A harness's sessions, or none with the reason logged: one unreadable store does not hide the
 * others' sessions. */
const orNone = (
  harness: string,
  work: Effect.Effect<readonly HarnessSessionDto[], TranscriptError>,
): Effect.Effect<readonly HarnessSessionDto[]> =>
  work.pipe(
    Effect.catch((error) =>
      Effect.sync(() => {
        console.error(`${harness} sessions: ${error.message}`);
        return [];
      }),
    ),
  );

/** One harness's transcripts, by the harness's id (the directory its copies are filed under): how
 * its copies read, and its store when there is one to ask here. */
export type IdentifiedTranscriptStore = {
  readonly harness: string;
  readonly copies: TranscriptCopies;
  readonly store?: TranscriptStore;
};

/** The transcripts over `harnesses`, asked in order. A copy is read by its harness's `copies`
 * whether or not that harness has a store here. */
export const transcriptsLayer = (
  harnesses: readonly IdentifiedTranscriptStore[],
): Layer.Layer<AgentTranscripts> => {
  const copiesOf = (harness: string | undefined): TranscriptCopies | undefined =>
    harnesses.find((one) => one.harness === harness)?.copies;
  const stores = harnesses.flatMap(({ harness, store }) => (store === undefined ? [] : [{ harness, store }]));
  return Layer.succeed(AgentTranscripts, {
    collect: ({ from, to }) =>
      Effect.gen(function* () {
        const scope = yield* scopeOf(from);
        let copied = 0;
        const notes: string[] = [];
        for (const { store } of stores) {
          const collected = yield* store.collect({ from, to, scope });
          copied += collected.copied;
          notes.push(...collected.notes);
        }
        return { copied, notes } satisfies CollectedTranscripts;
      }),

    sessions: ({ from, exclude }) =>
      Effect.gen(function* () {
        const scope = yield* scopeOf(from);
        // Each left-out directory as a path relative to the change; one outside it leaves nothing out.
        const change = resolve(from);
        const excluded = exclude
          .map((path) => resolve(path))
          .filter((path) => isWithin(change, path))
          .map((path) => relativeWithin(change, path));
        // Where a session ran, relative to the change; undefined when it is not the change's, or
        // ran somewhere left out.
        const whereOf = (cwd: string): string | undefined => {
          const base = scope.baseOf(cwd);
          if (base === undefined) return undefined;
          const where = relativeWithin(base, cwd);
          return excluded.some((left) => left === "" || where === left || where.startsWith(`${left}/`))
            ? undefined
            : where;
        };
        const found: HarnessSessionDto[] = [];
        for (const { harness, store } of stores)
          found.push(...(yield* orNone(harness, store.sessions({ from, scope, whereOf }))));
        return found.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      }),

    list: (dir) =>
      Effect.gen(function* () {
        const summaries: TranscriptSummaryDto[] = [];
        const walk = (path: string, prefix: string): Effect.Effect<void, TranscriptError> =>
          Effect.gen(function* () {
            for (const entry of yield* entriesOf(path)) {
              const id = prefix ? `${prefix}/${entry.name}` : entry.name;
              if (entry.directory) {
                yield* walk(join(path, entry.name), id);
                continue;
              }
              const copies = copiesOf(harnessOfCopy(id));
              if (copies === undefined || !entry.name.endsWith(copies.extension)) continue;
              const text = yield* attempt(`could not read ${id}`, () =>
                readFile(join(path, entry.name), "utf8"),
              );
              summaries.push(copies.parse(text, { id, where: whereOfCopy(id) }).summary);
            }
          });
        yield* walk(dir, "");
        return summaries.sort((a, b) => (b.startedAt ?? "").localeCompare(a.startedAt ?? ""));
      }),

    read: (dir, id) =>
      Effect.gen(function* () {
        const missing = new TranscriptNotFound({ id, message: `no transcript ${id}` });
        const target = resolve(dir, id);
        const rel = relative(dir, target);
        const copies = copiesOf(harnessOfCopy(id));
        if (!rel || rel.startsWith("..") || isAbsolute(rel) || copies === undefined) return yield* missing;
        const text = yield* attempt(`could not read ${id}`, async () => {
          try {
            return await readFile(target, "utf8");
          } catch (cause) {
            if (isMissing(cause)) return undefined;
            throw cause;
          }
        });
        if (text === undefined) return yield* missing;
        return copies.parse(text, { id, where: whereOfCopy(id) });
      }),
  });
};
