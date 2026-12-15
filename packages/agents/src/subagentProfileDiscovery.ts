/** Which subagent profiles a change can run, and which file wins a collision — pure, over files
 * already read. The sources, their precedence and the reference forms are
 * `@corvi/markdown/scoped`'s: a profile's id is its identity (its path without `.subagent.md`). */
import { Result } from "effect";

import type { SubagentSource } from "@corvi/contracts/subagents";
import { keyOf, mergeScopedFiles, resolveReference, type ReferenceMatch } from "@corvi/markdown/scoped";
import { parseSubagentProfileFile, type SubagentProfile } from "./subagentProfile.ts";

/** One file as discovery reads it: its id is its identity, the path without `.subagent.md`. */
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
  /** Every profile that parsed, the shadowed ones too: what a prefixed reference can name. */
  readonly all: readonly DiscoveredSubagentProfile[];
  /** Files that did not parse. They are skipped with their reasons and never hide the rest. */
  readonly skipped: readonly SkippedSubagentProfileFile[];
};

export { keyOf };

/** Parse every file and apply the precedence rules. Order survives: files come in scope order
 * (built-in, workspace, repositories) and the list keeps it. */
export const mergeSubagentProfileFiles = (
  files: readonly SubagentProfileFileInput[],
): SubagentProfileDiscovery => {
  const merged = mergeScopedFiles<SubagentProfileFileInput, SubagentProfile>(files, (file) => {
    if (file.readable === false) return { reasons: ["cannot read this file"] };
    const result = parseSubagentProfileFile(file.text);
    return Result.isSuccess(result) ? { value: result.success } : { reasons: result.failure.reasons };
  });
  const discovered = new Map(
    merged.parsed.map((entry) => [
      entry,
      {
        key: entry.key,
        id: entry.file.id,
        source: entry.file.source,
        ...(entry.file.origin === undefined ? {} : { origin: entry.file.origin }),
        sourceLabel: entry.file.originLabel ?? entry.file.origin,
        profile: entry.value,
      } satisfies DiscoveredSubagentProfile,
    ]),
  );
  return {
    profiles: merged.entries.map((entry) => discovered.get(entry)!),
    all: [...discovered.values()],
    skipped: merged.skipped,
  };
};

/** The profile a reference names — a key, a path or a bare name — among every profile that
 * parsed. A bare name two files in one source share is `ambiguous`, with both. */
export const findSubagentProfile = (
  discovery: SubagentProfileDiscovery,
  reference: string,
): ReferenceMatch<DiscoveredSubagentProfile> => {
  const match = resolveReference(
    discovery.all.map((profile) => ({ profile, file: profile })),
    reference,
  );
  switch (match.kind) {
    case "one":
      return { kind: "one", entry: match.entry.profile };
    case "ambiguous":
      return { kind: "ambiguous", entries: match.entries.map((entry) => entry.profile) };
    case "none":
      return match;
  }
};
