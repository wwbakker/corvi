/** Claude Code's transcript store: its `projects/` session files, each confirmed by the working
 * directory its entries record. */
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";

import { isWithin } from "@corvi/agents/paths";
import type { TranscriptError } from "@corvi/agents/transcripts";
import type { TranscriptCopies, TranscriptStore } from "@corvi/agents/harnesses";
import {
  attempt,
  copySessionFiles,
  entriesOf,
  headOf,
  sessionsFromFiles,
  type FoundSession,
} from "@corvi/agents/node";
import type { ClaudeAccountError } from "../trustModel.ts";
import { claudeAccountEnvironment } from "./trust.ts";
import { claudeProjectDirectoryPrefix, claudeSessionCwd, parseClaudeSession } from "../transcriptFormat.ts";

/** How much of a Claude Code session is read to find where it ran. */
const CLAUDE_HEAD_BYTES = 256 * 1024;

/** Where Claude Code keeps its sessions: `projects/` under its configuration directory
 * (`CLAUDE_CONFIG_DIR`, default `~/.claude`). */
export const claudeProjectsRoot = (
  env: Readonly<Record<string, string | undefined>> = process.env,
  home: string = homedir(),
): string => join(env.CLAUDE_CONFIG_DIR || join(home, ".claude"), "projects");

/** Claude Code's session files that ran in one of `bases` or below: the project directories named
 * after them, each session confirmed by the working directory its entries record. Only a project's
 * own sessions; a subagent's side chains live in folders beside them. */
const claudeSessionsUnder = (
  roots: readonly string[],
  bases: readonly string[],
): Effect.Effect<readonly FoundSession[], TranscriptError> =>
  Effect.gen(function* () {
    const prefixes = bases.map(claudeProjectDirectoryPrefix);
    const found: FoundSession[] = [];
    for (const root of roots) {
      for (const project of yield* entriesOf(root)) {
        if (!project.directory || !prefixes.some((prefix) => project.name.startsWith(prefix))) continue;
        for (const file of yield* entriesOf(join(root, project.name))) {
          if (file.directory || !file.name.endsWith(".jsonl")) continue;
          const path = join(root, project.name, file.name);
          // The working directory is recorded near the top; the whole file is read only when the
          // head of a large one does not have it.
          const head = yield* headOf(path, CLAUDE_HEAD_BYTES);
          const cwd =
            claudeSessionCwd(head.text) ??
            (head.whole
              ? undefined
              : claudeSessionCwd(yield* attempt(`could not read ${path}`, () => readFile(path, "utf8"))));
          if (cwd !== undefined && bases.some((base) => isWithin(base, cwd))) found.push({ path, cwd });
        }
      }
    }
    return found;
  });

/** Every `projects/` directory a claude started from `env` may have written to: the one `env`
 * itself names, and the one of the Omarchy account selected now. Omarchy's dispatcher sets
 * `CLAUDE_CONFIG_DIR` only inside its own process, so the server's environment does not say where
 * the sessions of a second account went (`claudeAccountEnvironment`). Both are given: the sessions
 * of the main account stay where they were, and a session's own working directory decides whose it
 * is. A session written under an account that is no longer the selected one is not found. */
export const claudeProjectsRoots = (
  env: Readonly<Record<string, string | undefined>> = process.env,
  home: string = homedir(),
): Effect.Effect<readonly string[], ClaudeAccountError> =>
  Effect.map(claudeAccountEnvironment(env), (account) => [
    ...new Set([claudeProjectsRoot(env, home), claudeProjectsRoot(account, home)]),
  ]);

/** Claude Code's store over its `projects/` directories; one that is not there holds no sessions. */
export const claudeTranscriptStore = (roots: readonly string[]): TranscriptStore => ({
  collect: ({ to, scope }) =>
    Effect.map(
      Effect.flatMap(claudeSessionsUnder(roots, scope.bases), (found) =>
        copySessionFiles("claude", found, { to, baseOf: scope.baseOf }),
      ),
      (copied) => ({ copied, notes: [] }),
    ),
  sessions: ({ scope, whereOf }) =>
    Effect.flatMap(claudeSessionsUnder(roots, scope.bases), (found) =>
      sessionsFromFiles("claude", found, parseClaudeSession, whereOf),
    ),
});

/** How Claude Code's copies read. */
export const claudeTranscriptCopies: TranscriptCopies = { extension: ".jsonl", parse: parseClaudeSession };
