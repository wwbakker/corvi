/** Which directories Corvi marks trusted in Claude Code's configuration, so a claude it starts
 * does not stop on "Do you trust this folder?".
 *
 * Claude Code has no flag that trusts a directory for an interactive session (agy's
 * `trustedWorkspaces` is session-only and exact; see `@corvi/antigravity-harness`). It keeps trust in its global
 * configuration file, as `projects["<absolute path>"].hasTrustDialogAccepted`, and a directory
 * counts as trusted when it, or an ancestor, has that entry — but inside a git repository the walk
 * up stops at the repository's root. So trusting a workspace's changes root once covers every
 * change root and subagent directory under it, and a repository worktree in a change needs its own
 * entry at its root. A directory outside the changes root is never trusted here: claude asks for
 * it as it always does. Entries under the changes root whose directory is gone are removed, so the
 * file does not collect one per change ever made. Checked against Claude Code 2.1.337. */
import { Schema } from "effect";

import { trimTrailingSeparators } from "@corvi/contracts/paths";

import { isWithin } from "@corvi/agents/paths";

/** Claude's configuration could not be read or written, or is not a JSON object (then it is left
 * as it is). A claude started anyway asks to trust its directory, as it would without Corvi. */
export class ClaudeTrustError extends Schema.TaggedError<ClaudeTrustError>()("ClaudeTrustError", {
  file: Schema.String,
  message: Schema.String,
  cause: Schema.optional(Schema.Unknown),
}) {}

/** The account a claude will run as could not be looked up: `helper` was there but failed, timed
 * out, or did not answer with one absolute directory. The caller still has the launch's own
 * environment to trust in. */
export class ClaudeAccountError extends Schema.TaggedError<ClaudeAccountError>()("ClaudeAccountError", {
  helper: Schema.String,
  message: Schema.String,
  cause: Schema.optional(Schema.Unknown),
}) {}

/** Claude Code's global configuration file: `.claude.json` in `CLAUDE_CONFIG_DIR` when that is
 * set, else in the home directory (not in `~/.claude`, where its sessions are). */
export const claudeGlobalConfigFile = (
  env: Readonly<Record<string, string | undefined>>,
  home: string,
): string => `${trimTrailingSeparators(env.CLAUDE_CONFIG_DIR || home)}/.claude.json`;

/** The directories to trust for a claude started in `directory`: none when `directory` is outside
 * the changes root (or the changes root is the file system root, which is no one change's); else
 * the changes root, and the root of the git repository `directory` is in when that repository
 * lies under the changes root. */
export const claudeTrustDirectories = (input: {
  readonly changesRoot: string;
  /** The directory claude starts in. */
  readonly directory: string;
  /** The root of the git repository `directory` is in, if any. */
  readonly repositoryRoot?: string;
}): readonly string[] => {
  const changesRoot = trimTrailingSeparators(input.changesRoot);
  if (changesRoot === "" || !isWithin(changesRoot, input.directory)) return [];
  const repositoryRoot =
    input.repositoryRoot === undefined ? undefined : trimTrailingSeparators(input.repositoryRoot);
  return repositoryRoot !== undefined &&
    repositoryRoot !== changesRoot &&
    isWithin(changesRoot, repositoryRoot)
    ? [changesRoot, repositoryRoot]
    : [changesRoot];
};

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** One project's entry, own keys only (a path is never a prototype property). */
const projectAt = (projects: Readonly<Record<string, unknown>>, directory: string): unknown =>
  Object.hasOwn(projects, directory) ? projects[directory] : undefined;

/** The entries of Claude's configuration that may be forgotten: projects strictly under the
 * changes root (never the root itself, however it is spelled). The caller keeps only those whose
 * directory is gone — a change's directories, and its repository worktrees, exist only while the
 * change does. None when the changes root is the file system root. */
export const claudeProjectsUnder = (config: unknown, changesRoot: string): readonly string[] => {
  const root = trimTrailingSeparators(changesRoot);
  if (root === "" || !isRecord(config) || !isRecord(config.projects)) return [];
  return Object.keys(config.projects).filter(
    (path) => trimTrailingSeparators(path) !== root && isWithin(root, path),
  );
};

/** Claude's configuration with `trust` trusted and the projects in `forget` removed, every other
 * field (and every other field of a trusted project) kept as it was. `changed` is false when
 * nothing differs, so nothing needs writing. `undefined` when `config` is not a JSON object, or
 * its `projects` is there but not one: not Corvi's to replace. A directory in both lists is
 * trusted. */
export const withClaudeTrust = (
  config: unknown,
  change: { readonly trust: readonly string[]; readonly forget: readonly string[] },
): { readonly config: Readonly<Record<string, unknown>>; readonly changed: boolean } | undefined => {
  if (!isRecord(config)) return undefined;
  if (config.projects !== undefined && !isRecord(config.projects)) return undefined;
  const projects = config.projects ?? {};
  const missing = change.trust.filter((directory) => {
    const project = projectAt(projects, directory);
    return !isRecord(project) || project.hasTrustDialogAccepted !== true;
  });
  const forgotten = change.forget.filter(
    (directory) => Object.hasOwn(projects, directory) && !change.trust.includes(directory),
  );
  if (missing.length === 0 && forgotten.length === 0) return { config, changed: false };
  const kept = Object.fromEntries(Object.entries(projects).filter(([path]) => !forgotten.includes(path)));
  const trusted = Object.fromEntries(
    missing.map((directory) => {
      const project = projectAt(projects, directory);
      return [directory, { ...(isRecord(project) ? project : {}), hasTrustDialogAccepted: true }];
    }),
  );
  return { config: { ...config, projects: { ...kept, ...trusted } }, changed: true };
};
