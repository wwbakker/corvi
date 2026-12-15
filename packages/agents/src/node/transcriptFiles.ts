/** The file reads every harness's transcript store shares: a directory's entries, a file's first
 * line or its head, when it last changed, and a session file turned into a session to resume. */
import { copyFile, mkdir, open, readFile, readdir, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import { Effect } from "effect";

import type { HarnessSessionDto, TranscriptDto } from "@corvi/contracts/transcripts";
import { TranscriptError, relativeWithin } from "../transcripts.ts";
import { isWithin } from "../paths.ts";

export const describe = (cause: unknown): string => (cause instanceof Error ? cause.message : String(cause));

export const attempt = <A>(what: string, work: () => Promise<A>): Effect.Effect<A, TranscriptError> =>
  Effect.tryPromise({
    try: work,
    catch: (cause) => new TranscriptError({ message: `${what}: ${describe(cause)}`, cause }),
  });

export const isMissing = (cause: unknown): boolean =>
  typeof cause === "object" && cause !== null && (cause as { code?: unknown }).code === "ENOENT";

/** A directory's entries; a directory that is not there has none. */
export const entriesOf = (
  dir: string,
): Effect.Effect<readonly { readonly name: string; readonly directory: boolean }[], TranscriptError> =>
  attempt(`could not list ${dir}`, async () => {
    try {
      const entries = await readdir(dir, { withFileTypes: true });
      return entries.map((entry) => ({ name: entry.name, directory: entry.isDirectory() }));
    } catch (cause) {
      if (isMissing(cause) || (cause as { code?: unknown }).code === "ENOTDIR") return [];
      throw cause;
    }
  });

/** A file's first line, read without loading a session of megabytes. */
export const firstLineOf = (path: string): Effect.Effect<string, TranscriptError> =>
  attempt(`could not read ${path}`, async () => {
    const handle = await open(path, "r");
    try {
      const chunks: Buffer[] = [];
      const buffer = Buffer.alloc(64 * 1024);
      for (let position = 0; position < 4 * 1024 * 1024;) {
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, position);
        if (bytesRead === 0) break;
        const chunk = buffer.subarray(0, bytesRead);
        const newline = chunk.indexOf(10);
        if (newline >= 0) {
          chunks.push(Buffer.from(chunk.subarray(0, newline)));
          break;
        }
        chunks.push(Buffer.from(chunk));
        position += bytesRead;
      }
      return Buffer.concat(chunks).toString("utf8");
    } finally {
      await handle.close();
    }
  });

/** The start of a file, and whether that is all of it. */
export const headOf = (
  path: string,
  bytes: number,
): Effect.Effect<{ readonly text: string; readonly whole: boolean }, TranscriptError> =>
  attempt(`could not read ${path}`, async () => {
    const handle = await open(path, "r");
    try {
      const buffer = Buffer.alloc(bytes);
      const { bytesRead } = await handle.read(buffer, 0, bytes, 0);
      return { text: buffer.subarray(0, bytesRead).toString("utf8"), whole: bytesRead < bytes };
    } finally {
      await handle.close();
    }
  });

/** A session file in a harness's store, and the working directory it says it ran in. */
export type FoundSession = { readonly path: string; readonly cwd: string };

/** When a file last changed, as an ISO time. */
export const modifiedAt = (path: string): Effect.Effect<string, TranscriptError> =>
  Effect.map(
    attempt(`could not read ${path}`, () => stat(path)),
    (info) => info.mtime.toISOString(),
  );

/** The sessions to resume among session files found in a store: each one that ran in the change
 * (`whereOf`) and that somebody said something in, once even when two roots show it. */
export const sessionsFromFiles = (
  harness: string,
  found: readonly FoundSession[],
  parse: (text: string, meta: { readonly id: string; readonly where: string }) => TranscriptDto,
  whereOf: (cwd: string) => string | undefined,
): Effect.Effect<readonly HarnessSessionDto[], TranscriptError> =>
  Effect.gen(function* () {
    const sessions: HarnessSessionDto[] = [];
    const seen = new Set<string>();
    for (const { path, cwd } of found) {
      const where = whereOf(cwd);
      if (where === undefined) continue;
      // One file that cannot be read (removed while listing) is left out, not the harness.
      const session = yield* Effect.gen(function* () {
        const text = yield* attempt(`could not read ${path}`, () => readFile(path, "utf8"));
        const { summary, entries } = parse(text, { id: basename(path, ".jsonl"), where });
        // A session nobody said anything in has nothing to go back to.
        if (!entries.some((entry) => entry._tag === "Message" && entry.role === "user")) return undefined;
        return {
          harness,
          sessionId: summary.sessionId,
          cwd,
          where,
          ...(summary.title === undefined ? {} : { title: summary.title }),
          updatedAt: yield* modifiedAt(path),
        } satisfies HarnessSessionDto;
      }).pipe(
        Effect.catch((error) =>
          Effect.sync(() => {
            console.error(`${harness} sessions: ${error.message}`);
            return undefined;
          }),
        ),
      );
      // The same session seen through two configured roots is one session.
      if (session === undefined || seen.has(session.sessionId)) continue;
      seen.add(session.sessionId);
      sessions.push(session);
    }
    return sessions;
  });

/** Copy session files found in a store into `to/<harness>/<where>/`, each one that ran in the change
 * and is not itself among the copies. */
export const copySessionFiles = (
  harness: string,
  found: readonly FoundSession[],
  input: { readonly to: string; readonly baseOf: (cwd: string) => string | undefined },
): Effect.Effect<number, TranscriptError> =>
  Effect.gen(function* () {
    let copied = 0;
    for (const session of found) {
      const base = input.baseOf(session.cwd);
      if (base === undefined || isWithin(input.to, session.cwd)) continue;
      const where = relativeWithin(base, session.cwd);
      yield* attempt(`could not copy ${session.path}`, async () => {
        await mkdir(join(input.to, harness, where), { recursive: true });
        await copyFile(session.path, join(input.to, harness, where, basename(session.path)));
      });
      copied += 1;
    }
    return copied;
  });
