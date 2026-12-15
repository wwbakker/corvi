/** opencode's transcript store: asked through its own CLI, never its database, per directory an
 * agent could have run in, and every session confirmed by the directory its export records. */
import { spawn } from "node:child_process";
import { mkdir, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";

import type { HarnessSessionDto } from "@corvi/contracts/transcripts";
import { isWithin } from "@corvi/agents/paths";
import { TranscriptError, relativeWithin } from "@corvi/agents/transcripts";
import type { TranscriptCopies, TranscriptStore } from "@corvi/agents/harnesses";
import { attempt, describe, entriesOf } from "@corvi/agents/node";
import { parseOpencodeExport, parseOpencodeSessionList } from "../transcriptFormat.ts";

/** How opencode is asked about its sessions. The node implementation runs its CLI; tests script it. */
export type OpencodeCli = {
  /** `opencode session list --format json`, run in `cwd`. Undefined when opencode is not installed. */
  readonly listSessions: (cwd: string) => Effect.Effect<string | undefined, TranscriptError>;
  /** `opencode session export <id>`: the session as JSON. */
  readonly exportSession: (id: string) => Effect.Effect<string, TranscriptError>;
};

/** No CLI call here waits longer: a hung opencode must not hold an archive step forever. */
const OPENCODE_TIMEOUT_MS = 60_000;

const runOpencode = (
  args: readonly string[],
  cwd: string,
): Effect.Effect<{ readonly code: number; readonly stdout: string } | undefined, TranscriptError> =>
  Effect.tryPromise({
    try: () =>
      new Promise<{ readonly code: number; readonly stdout: string } | undefined>(
        (resolvePromise, reject) => {
          // `--standalone`: a private server for this one command, not the background service a
          // plain call would leave running.
          const child = spawn("opencode", [...args, "--standalone"], {
            cwd,
            stdio: ["ignore", "pipe", "pipe"],
          });
          let stdout = "";
          child.stdout.setEncoding("utf8");
          child.stdout.on("data", (chunk: string) => {
            stdout += chunk;
          });
          child.stderr.resume();
          const timer = setTimeout(() => child.kill("SIGTERM"), OPENCODE_TIMEOUT_MS);
          child.on("error", (cause: NodeJS.ErrnoException) => {
            clearTimeout(timer);
            if (cause.code === "ENOENT") resolvePromise(undefined);
            else reject(cause);
          });
          child.on("close", (code) => {
            clearTimeout(timer);
            resolvePromise({ code: code ?? -1, stdout });
          });
        },
      ),
    catch: (cause) => new TranscriptError({ message: `could not run opencode: ${describe(cause)}`, cause }),
  });

export const nodeOpencodeCli: OpencodeCli = {
  listSessions: (cwd) =>
    Effect.flatMap(
      runOpencode(["session", "list", "--format", "json", "--max-count", "10000"], cwd),
      (result) =>
        result === undefined
          ? Effect.succeed<string | undefined>(undefined)
          : result.code === 0
            ? Effect.succeed(result.stdout)
            : Effect.fail(
                new TranscriptError({
                  message: `opencode session list exited with ${result.code} in ${cwd}`,
                }),
              ),
    ),
  exportSession: (id) =>
    Effect.flatMap(runOpencode(["session", "export", id], homedir()), (result) =>
      result !== undefined && result.code === 0
        ? Effect.succeed(result.stdout)
        : Effect.fail(new TranscriptError({ message: `opencode session export ${id} failed` })),
    ),
};

/** Where opencode keeps its sessions, by its own environment: `OPENCODE_DB`, else its data
 * directory's `opencode/opencode.db`. */
export const opencodeDatabase = (
  env: Readonly<Record<string, string | undefined>> = process.env,
  home: string = homedir(),
): string =>
  env.OPENCODE_DB || join(env.XDG_DATA_HOME || join(home, ".local", "share"), "opencode", "opencode.db");

/** opencode's CLI when opencode has ever stored a session here, and nothing otherwise: an
 * opencode that has no database has nothing to be asked about, and is not started for it. */
export const opencodeIfUsed = (
  env: Readonly<Record<string, string | undefined>> = process.env,
  home: string = homedir(),
): Effect.Effect<OpencodeCli | undefined> =>
  attempt("", () => stat(opencodeDatabase(env, home))).pipe(
    Effect.map((): OpencodeCli | undefined => nodeOpencodeCli),
    Effect.orElseSucceed(() => undefined),
  );

/** opencode's store over its CLI. */
export const opencodeTranscriptStore = (cli: OpencodeCli): TranscriptStore => ({
  collect: ({ from, to, scope }) =>
    Effect.gen(function* () {
      const { baseOf } = scope;
      const inCopies = (cwd: string): boolean => isWithin(to, cwd);
      let copied = 0;
      const notes: string[] = [];
      // Asked per directory an agent could have run in — the change, its checkouts and its
      // subagents — and every session confirmed by the directory its export records.
      const top = yield* entriesOf(from);
      const subagents = yield* entriesOf(join(from, "subagents"));
      const places = [
        String(from),
        ...top
          .filter((entry) => entry.directory && join(from, entry.name) !== String(to))
          .map((entry) => join(from, entry.name)),
        ...subagents.filter((entry) => entry.directory).map((entry) => join(from, "subagents", entry.name)),
      ];
      const seen = new Set<string>();
      // A directory that is gone (a backfill of an old archive) has nobody to ask.
      for (const place of top.length === 0 ? [] : places) {
        const answer = yield* cli.listSessions(place).pipe(Effect.result);
        if (answer._tag === "Failure") {
          notes.push(answer.failure.message);
          continue;
        }
        const listed = answer.success;
        if (listed === undefined) {
          notes.push("opencode is not installed");
          break;
        }
        const ids = parseOpencodeSessionList(listed).map((session) => session.id);
        for (const id of ids) {
          if (seen.has(id)) continue;
          seen.add(id);
          const exportedAnswer = yield* cli.exportSession(id).pipe(Effect.result);
          if (exportedAnswer._tag === "Failure") {
            notes.push(exportedAnswer.failure.message);
            continue;
          }
          const exported = exportedAnswer.success;
          const cwd = parseOpencodeExport(exported, { id, where: "" }).summary.cwd;
          const base = baseOf(cwd);
          if (base === undefined || inCopies(cwd)) continue;
          const where = relativeWithin(base, cwd);
          yield* attempt(`could not write the opencode session ${id}`, async () => {
            await mkdir(join(to, "opencode", where), { recursive: true });
            await writeFile(join(to, "opencode", where, `${id}.json`), exported);
          });
          copied += 1;
        }
      }
      return { copied, notes };
    }),
  sessions: ({ from, whereOf }) =>
    Effect.gen(function* () {
      // Asked in the change and each directory directly in it that is not left out — its
      // checkouts — and only for the sessions its own list confirms ran there. A change directory
      // that is not there has nobody to ask; an empty one is still asked.
      const present = yield* attempt("", () => stat(from)).pipe(
        Effect.map(() => true),
        Effect.orElseSucceed(() => false),
      );
      if (!present) return [];
      const top = yield* entriesOf(from);
      const places = [
        String(from),
        ...top
          .filter((entry) => entry.directory && whereOf(join(from, entry.name)) !== undefined)
          .map((entry) => join(from, entry.name)),
      ];
      const seen = new Set<string>();
      const sessions: HarnessSessionDto[] = [];
      for (const place of places) {
        // A directory opencode fails in is left out; the others still answer.
        const answer = yield* cli.listSessions(place).pipe(Effect.result);
        if (answer._tag === "Failure") {
          console.error(`opencode sessions: ${answer.failure.message}`);
          continue;
        }
        const listed = answer.success;
        if (listed === undefined) break;
        for (const session of parseOpencodeSessionList(listed)) {
          if (seen.has(session.id)) continue;
          const cwd = session.directory ?? place;
          const where = whereOf(cwd);
          if (where === undefined || session.updatedAt === undefined) continue;
          seen.add(session.id);
          sessions.push({
            harness: "opencode",
            sessionId: session.id,
            cwd,
            where,
            ...(session.title === undefined ? {} : { title: session.title }),
            updatedAt: session.updatedAt,
          });
        }
      }
      return sessions;
    }),
});

/** How opencode's copies (its exports) read. */
export const opencodeTranscriptCopies: TranscriptCopies = { extension: ".json", parse: parseOpencodeExport };
