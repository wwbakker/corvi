/** Which subagent profiles a change can run, and which file wins a collision — pure, over files
 * already read.
 *
 * The same scopes and precedence as actions: repository > workspace > global. A
 * file of the same id in a more specific scope shadows the rest outright; the same id in two
 * repositories is not a collision at all — both are listed, each qualified by its repository's
 * name, because a checkout's profiles travel with the checkout. */
import { Result } from "effect";

import type { SubagentSource } from "@corvi/contracts/subagents";
import { keyOf, mergeScopedFiles } from "@corvi/markdown/scoped";
import { parseSubagentProfileFile, type SubagentProfile } from "./subagentProfile.ts";

/** One file as discovery reads it: its id is the filename without `.md`. */
export type SubagentProfileFileInput = {
  readonly id: string;
  readonly source: SubagentSource;
  /** The workspace id or repository name the file came from; part of the key. */
  readonly origin?: string;
  /** How the source is shown beside the label ("orders-api"). */
  readonly originLabel?: string;
  readonly text: string;
  /** False when the file could not be read: skipped with that reason rather than hidden. */
  readonly readable?: boolean;
};

/** One runnable profile and where it came from. */
export type DiscoveredSubagentProfile = {
  /** Names the file's place, not its text: `repository:orders-api:reviewer`. */
  readonly key: string;
  readonly id: string;
  readonly source: SubagentSource;
  /** The workspace id or repository name the file came from. */
  readonly origin?: string;
  readonly sourceLabel?: string;
  readonly profile: SubagentProfile;
};

export type SkippedSubagentProfileFile = {
  readonly key: string;
  readonly reasons: readonly string[];
};

export type SubagentProfileDiscovery = {
  readonly profiles: readonly DiscoveredSubagentProfile[];
  /** Files that did not parse. They are skipped with their reasons and never hide the rest. */
  readonly skipped: readonly SkippedSubagentProfileFile[];
};

export { keyOf };

/** Parse every file and apply the precedence rules. Order survives: files come in scope order
 * (global, workspace, repositories) and the list keeps it. */
export const mergeSubagentProfileFiles = (
  files: readonly SubagentProfileFileInput[],
): SubagentProfileDiscovery => {
  const merged = mergeScopedFiles<SubagentProfileFileInput, SubagentProfile>(files, (file) => {
    if (file.readable === false) return { reasons: ["cannot read this file"] };
    const result = parseSubagentProfileFile(file.text);
    return Result.isSuccess(result) ? { value: result.success } : { reasons: result.failure.reasons };
  });
  return {
    profiles: merged.entries.map(({ key, file, value }) => ({
      key,
      id: file.id,
      source: file.source,
      ...(file.origin === undefined ? {} : { origin: file.origin }),
      sourceLabel: file.originLabel ?? file.origin,
      profile: value,
    })),
    skipped: merged.skipped,
  };
};

/** What a name stands for among discovered profiles: one profile, several that share the id, or
 * nothing. */
export type ProfileNameMatch =
  | { readonly kind: "one"; readonly profile: DiscoveredSubagentProfile }
  | { readonly kind: "several"; readonly keys: readonly string[] }
  | { readonly kind: "none" };

/** The profile a name stands for: by its key, or — when the name has no scope — by its id, when
 * one profile has that id. A shipped profile's old key (`builtin:reviewer`) names its id. The same
 * id in two repositories is two profiles, so a bare id that fits several is `several`, with their
 * keys, rather than a guess. */
export const matchProfileName = (
  profiles: readonly DiscoveredSubagentProfile[],
  name: string,
): ProfileNameMatch => {
  const byKey =
    profiles.find((profile) => profile.key === name) ??
    (name.startsWith("builtin:")
      ? profiles.find((profile) => profile.id === name.slice("builtin:".length))
      : undefined);
  if (byKey !== undefined) return { kind: "one", profile: byKey };
  const byId = name.includes(":") ? [] : profiles.filter((profile) => profile.id === name);
  const [only] = byId;
  if (only === undefined) return { kind: "none" };
  return byId.length === 1
    ? { kind: "one", profile: only }
    : { kind: "several", keys: byId.map((profile) => profile.key) };
};
