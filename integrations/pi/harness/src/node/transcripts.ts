/** pi's transcript store: its session files, wherever its configuration puts them, each confirmed by
 * the working directory its header records. */
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { Effect } from "effect";

import { isWithin } from "@corvi/agents/paths";
import type { TranscriptError } from "@corvi/agents/transcripts";
import type { TranscriptCopies, TranscriptStore } from "@corvi/agents/harnesses";
import {
  attempt,
  copySessionFiles,
  entriesOf,
  firstLineOf,
  sessionsFromFiles,
  type FoundSession,
} from "@corvi/agents/node";
import { parsePiHeader, parsePiSession, piSessionDirectoryPrefix } from "../transcriptFormat.ts";

/** Where pi keeps sessions on this machine, every place its configuration can name — in pi's own
 * order of precedence, all of them, since sessions written under an earlier configuration are still
 * there: `PI_CODING_AGENT_SESSION_DIR`, the `sessionDir` setting, then the agent directory's
 * `sessions/` (`PI_CODING_AGENT_DIR`, default `~/.pi/agent`). `--session-dir` on one run cannot be
 * known afterwards. */
export const piSessionRoots = (
  env: Readonly<Record<string, string | undefined>> = process.env,
  home: string = homedir(),
): Effect.Effect<readonly string[]> =>
  Effect.gen(function* () {
    const expand = (path: string): string => (path.startsWith("~") ? join(home, path.slice(1)) : path);
    const agentDir = expand(env.PI_CODING_AGENT_DIR || join(home, ".pi", "agent"));
    const settings = yield* attempt("could not read pi's settings", () =>
      readFile(join(agentDir, "settings.json"), "utf8"),
    ).pipe(Effect.orElseSucceed(() => ""));
    const configured = (() => {
      try {
        const parsed: unknown = JSON.parse(settings);
        const value =
          typeof parsed === "object" && parsed !== null
            ? (parsed as { sessionDir?: unknown }).sessionDir
            : undefined;
        // A relative `sessionDir` resolves from wherever pi was started, which nothing records.
        return typeof value === "string" && isAbsolute(expand(value)) ? expand(value) : undefined;
      } catch {
        return undefined;
      }
    })();
    const roots = [
      env.PI_CODING_AGENT_SESSION_DIR ? expand(env.PI_CODING_AGENT_SESSION_DIR) : undefined,
      configured,
      join(agentDir, "sessions"),
    ];
    return [...new Set(roots.filter((root): root is string => Boolean(root)))];
  });

/** pi's session files that ran in one of `bases` or below: the session directories named after
 * them, each session confirmed by the working directory its header records. */
export const piSessionsUnder = (
  roots: readonly string[],
  bases: readonly string[],
): Effect.Effect<readonly FoundSession[], TranscriptError> =>
  Effect.gen(function* () {
    const prefixes = bases.map(piSessionDirectoryPrefix);
    const found: FoundSession[] = [];
    const consider = (path: string): Effect.Effect<void, TranscriptError> =>
      Effect.gen(function* () {
        const header = parsePiHeader(yield* firstLineOf(path));
        if (header && bases.some((base) => isWithin(base, header.cwd))) found.push({ path, cwd: header.cwd });
      });
    for (const root of roots) {
      for (const entry of yield* entriesOf(root)) {
        if (!entry.directory) {
          // A `sessionDir` that is not grouped by directory keeps the files right here.
          if (entry.name.endsWith(".jsonl")) yield* consider(join(root, entry.name));
          continue;
        }
        if (!prefixes.some((prefix) => entry.name.startsWith(prefix))) continue;
        for (const file of yield* entriesOf(join(root, entry.name))) {
          if (!file.directory && file.name.endsWith(".jsonl"))
            yield* consider(join(root, entry.name, file.name));
        }
      }
    }
    return found;
  });

/** pi's store over its session roots. */
export const piTranscriptStore = (roots: readonly string[]): TranscriptStore => ({
  collect: ({ to, scope }) =>
    Effect.map(
      Effect.flatMap(piSessionsUnder(roots, scope.bases), (found) =>
        copySessionFiles("pi", found, { to, baseOf: scope.baseOf }),
      ),
      (copied) => ({ copied, notes: [] }),
    ),
  sessions: ({ scope, whereOf }) =>
    Effect.flatMap(piSessionsUnder(roots, scope.bases), (found) =>
      sessionsFromFiles("pi", found, parsePiSession, whereOf),
    ),
});

/** How pi's copies read. */
export const piTranscriptCopies: TranscriptCopies = { extension: ".jsonl", parse: parsePiSession };
