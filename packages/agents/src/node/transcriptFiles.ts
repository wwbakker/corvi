/** The file reads every harness's transcript store shares: a directory's entries, a file's first
 * line or its head, when it last changed, and a session file turned into a session to resume. */
import { isUtf8 } from "node:buffer";
import { copyFile, mkdir, open, readFile, readdir, stat, utimes, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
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

/** A file's bytes with every path in one of `directories` (the longest first) under `to`. An image
 * or another binary file is not text to rewrite. */
const movedBytes = (bytes: Buffer, directories: readonly string[], to: string): string | Buffer =>
  isUtf8(bytes) && !bytes.includes(0)
    ? directories.reduce((text, from) => withDirectoryInJson(text, from, to), bytes.toString("utf8"))
    : bytes;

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

/** `text` with every mention of the directory `from`, as JSON writes it, saying `to`: `from` itself
 * and anything below it, never a neighbour whose name only starts the same. */
export const withDirectoryInJson = (text: string, from: string, to: string): string => {
  const written = (path: string): string => JSON.stringify(path).slice(1, -1);
  const pattern = written(from).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return text.replace(new RegExp(`(?<![A-Za-z0-9._~-])${pattern}(?![A-Za-z0-9._-])`, "g"), () => written(to));
};

/** Copy session files found in a store (text files of JSON) as sessions of another directory: those
 * that ran in one of `from` or below go to the folder of the same place under `to`, with every path
 * they record moved the same way. What a session keeps beside its file, in a folder of its own
 * name, goes with it. A copy keeps its file's time, and a session the other store holds a newer
 * file of is left as it is there: the same session can be filed under two spellings of one
 * directory, and the one written last is the conversation. Answers how many were copied. */
export const relocateFoundSessions = (input: {
  readonly found: readonly FoundSession[];
  readonly from: readonly string[];
  readonly to: string;
  /** The folder, in the other store, of the sessions that ran in `cwd`. */
  readonly folderOf: (cwd: string) => string;
  /** What a session's file name ends with. */
  readonly extension: string;
}): Effect.Effect<number, TranscriptError> =>
  Effect.gen(function* () {
    // The longest first: a directory inside another is not taken for it.
    const directories = [...input.from].sort((a, b) => b.length - a.length);
    const moved = (bytes: Buffer): string | Buffer => movedBytes(bytes, directories, input.to);
    const copyTree = (from: string, to: string): Effect.Effect<void, TranscriptError> =>
      Effect.gen(function* () {
        yield* attempt(`could not make ${to}`, () => mkdir(to, { recursive: true }));
        for (const entry of yield* entriesOf(from)) {
          if (entry.directory) yield* copyTree(join(from, entry.name), join(to, entry.name));
          else
            yield* attempt(`could not copy ${join(from, entry.name)}`, async () =>
              writeFile(join(to, entry.name), moved(await readFile(join(from, entry.name)))),
            );
        }
      });
    let copied = 0;
    for (const { path, cwd } of input.found) {
      const base = directories.find((one) => isWithin(one, cwd));
      if (base === undefined) continue;
      const name = basename(path);
      const target = input.folderOf(input.to + cwd.slice(base.length));
      const written = yield* attempt(`could not copy ${path}`, async () => {
        const ours = await stat(path);
        const theirs = await stat(join(target, name)).catch(() => undefined);
        if (theirs !== undefined && theirs.mtimeMs > ours.mtimeMs) return false;
        await mkdir(target, { recursive: true });
        await writeFile(join(target, name), moved(await readFile(path)));
        await utimes(join(target, name), ours.atime, ours.mtime);
        return true;
      });
      if (!written) continue;
      const beside = name.slice(0, -input.extension.length);
      if ((yield* entriesOf(join(dirname(path), beside))).length > 0)
        yield* copyTree(join(dirname(path), beside), join(target, beside));
      copied += 1;
    }
    return copied;
  });

/** Copy what a store keeps for a directory beside its sessions, in a folder called `name`: for each
 * of `from`, each directory a session ran in, and those between. A file the other store holds a
 * newer one of is left as it is there. */
const relocateBeside = (input: {
  readonly name: string;
  readonly ran: readonly string[];
  readonly from: { readonly root: string; readonly directories: readonly string[] };
  readonly to: { readonly root: string; readonly directory: string };
  readonly folderOf: (cwd: string) => string;
}): Effect.Effect<void, TranscriptError> =>
  Effect.gen(function* () {
    const bases = [...input.from.directories].sort((a, b) => b.length - a.length);
    const places = new Map(bases.map((base) => [base, input.to.directory]));
    for (const cwd of input.ran) {
      const base = bases.find((one) => isWithin(one, cwd));
      if (base === undefined) continue;
      for (let at = cwd; at !== base; at = dirname(at))
        places.set(at, input.to.directory + at.slice(base.length));
    }
    const copyNewer = (from: string, to: string): Effect.Effect<void, TranscriptError> =>
      Effect.gen(function* () {
        for (const entry of yield* entriesOf(from)) {
          const [ours, theirs] = [join(from, entry.name), join(to, entry.name)];
          if (entry.directory) yield* copyNewer(ours, theirs);
          else
            yield* attempt(`could not copy ${ours}`, async () => {
              const written = await stat(ours).catch(() => undefined);
              // A link to a folder, or to nothing, must not keep the sessions from going.
              if (written?.isFile() !== true) return;
              const present = await stat(theirs).catch(() => undefined);
              if (present !== undefined && present.mtimeMs > written.mtimeMs) return;
              await mkdir(to, { recursive: true });
              await writeFile(theirs, movedBytes(await readFile(ours), bases, input.to.directory));
              await utimes(theirs, written.atime, written.mtime);
            });
        }
      });
    for (const [here, there] of places)
      yield* copyNewer(
        join(input.from.root, input.folderOf(here), input.name),
        join(input.to.root, input.folderOf(there), input.name),
      );
  });

/** `relocateFoundSessions` for a store that files each session in a folder named after where it
 * ran, and says where that was in the session's own text. */
export const relocateSessionFiles = (input: {
  readonly from: { readonly root: string; readonly directories: readonly string[] };
  readonly to: { readonly root: string; readonly directory: string };
  /** What the folder of a directory, and of anything below it, starts with. */
  readonly prefixOf: (directory: string) => string;
  /** The folder of the sessions that ran in `cwd`. */
  readonly folderOf: (cwd: string) => string;
  /** Where a session ran, from its text. */
  readonly cwdOf: (text: string) => string | undefined;
  /** What a session's file name ends with. */
  readonly extension: string;
  /** A folder the store keeps for a directory beside its sessions, which goes with them. */
  readonly beside?: string;
}): Effect.Effect<number, TranscriptError> =>
  Effect.gen(function* () {
    const prefixes = input.from.directories.map(input.prefixOf);
    const found: FoundSession[] = [];
    for (const folder of yield* entriesOf(input.from.root)) {
      if (!folder.directory || !prefixes.some((prefix) => folder.name.startsWith(prefix))) continue;
      for (const file of yield* entriesOf(join(input.from.root, folder.name))) {
        if (file.directory || !file.name.endsWith(input.extension)) continue;
        const path = join(input.from.root, folder.name, file.name);
        const cwd = input.cwdOf(yield* attempt(`could not read ${path}`, () => readFile(path, "utf8")));
        if (cwd !== undefined) found.push({ path, cwd });
      }
    }
    if (input.beside !== undefined)
      yield* relocateBeside({
        name: input.beside,
        ran: found.map(({ cwd }) => cwd),
        from: input.from,
        to: input.to,
        folderOf: input.folderOf,
      });
    return yield* relocateFoundSessions({
      found,
      from: input.from.directories,
      to: input.to.directory,
      folderOf: (cwd) => join(input.to.root, input.folderOf(cwd)),
      extension: input.extension,
    });
  });
