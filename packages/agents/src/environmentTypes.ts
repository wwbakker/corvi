/** A generated environment, as every harness that has one shares it: the resolved view the page
 * shows (chain, each section's items with their effective state and origin, warnings), the error a
 * generation fails with, and where a change's generated directories live. What a harness plans
 * into it is its own (`generatedEnvironment` on its implementation).
 *
 * Paths use `/` on purpose: Corvi's server runs on macOS and Linux, and this module stays free of
 * `node:path` so the browser can import the view types.
 */
import { Schema } from "effect";

import type { Harness, HarnessProfileSkillsMode } from "@corvi/contracts/harness-profiles";
import type { HarnessProfileWarning, ResolvedHarnessProfile } from "./harnessProfileDiscovery.ts";

/** The scope roots a relative `include`/`exclude` path resolves against: a workspace's config
 * directory, or a checkout root. */
export type HarnessProfileScopeRoots = {
  readonly workspaces: readonly { readonly id: string; readonly dir: string }[];
  readonly repositories: readonly { readonly name: string; readonly dir: string }[];
};

/** The scope root of a discovered profile, or `undefined` for a built-in. */
export const harnessProfileScopeRoot = (
  profile: Pick<ResolvedHarnessProfile, "source" | "origin">,
  roots: HarnessProfileScopeRoots,
): string | undefined => {
  switch (profile.source) {
    case "workspace":
      return roots.workspaces.find((workspace) => workspace.id === profile.origin)?.dir;
    case "repository":
      return roots.repositories.find((repository) => repository.name === profile.origin)?.dir;
    case "builtin":
      return undefined;
  }
};

/** How one discovered item ends up in the generated environment. */
export type EnvironmentItemState = "included" | "excluded";
/** Why it is there, or not there. "added-by-corvi" is Corvi's own extension, which no base
 * directory declared, or a Corvi skill the section's mode gives the pane. */
export type EnvironmentItemOrigin = "inherited" | "included" | "excluded" | "added-by-corvi";

export type EnvironmentItemLocation =
  | "extensions"
  | "skills"
  | "agents-skills"
  | "settings"
  | "mcp"
  | "corvi"
  | "corvi-skills"
  | "builtin"
  | "file";

/** One discovered item as the page shows it: what it is, its effective state, and where that
 * came from. A path entry that matched no base item is a `file` item. */
export type EnvironmentItem = {
  readonly name: string;
  readonly state: EnvironmentItemState;
  readonly origin: EnvironmentItemOrigin;
  readonly location: EnvironmentItemLocation;
  readonly path?: string;
  readonly source?: string;
  readonly byCorvi?: boolean;
};

export type EnvironmentSection = {
  /** The section's mode; only the skills section takes `harness` and `corvi`. */
  readonly mode: HarnessProfileSkillsMode;
  readonly items: readonly EnvironmentItem[];
};

export type EnvironmentView = {
  readonly key: string;
  readonly id: string;
  readonly label: string;
  readonly source: ResolvedHarnessProfile["source"];
  readonly sourceLabel?: string;
  readonly harness: Harness;
  readonly chain: ResolvedHarnessProfile["chain"];
  readonly generatedDir: string;
  readonly model?: { readonly provider?: string; readonly id: string };
  readonly effort?: string;
  readonly enabledModels?: readonly string[];
  readonly instructions: {
    readonly origin: "profile" | "base" | "none";
    readonly text?: string;
  };
  readonly sections: {
    readonly extensions: EnvironmentSection;
    readonly skills: EnvironmentSection;
    readonly packages: EnvironmentSection;
    readonly mcp: EnvironmentSection;
  };
  readonly warnings: readonly HarnessProfileWarning[];
};

export type EnvironmentGenerationOperation = "read" | "write" | "unsupported-harness";

/** A generation failure. `path` names the file for read/write failures; `agent` names the
 * unsupported agent when generation is asked for one. */
export class EnvironmentGenerationError extends Schema.TaggedError<EnvironmentGenerationError>()(
  "EnvironmentGenerationError",
  {
    operation: Schema.Literals(["read", "write", "unsupported-harness"]),
    path: Schema.optional(Schema.String),
    harness: Schema.optional(Schema.String),
    message: Schema.String,
    cause: Schema.optional(Schema.Unknown),
  },
) {}

// --- Where a generated environment lives -----------------------------------------------------

/** One directory name, with anything that could leave the tree or confuse a separator replaced.
 * A change id, workspace id, repository name and profile id are already file-shaped; this keeps a
 * foreign one from writing outside the state directory. */
export const safeSegment = (value: string): string => {
  // A reversible escape: unsafe characters become `-x<codepoint>`, so two ids that differ only by
  // punctuation cannot land in the same directory. Leading dots are escaped too, so no segment is
  // `.` or `..` and nothing leaves the state tree.
  const cleaned = value
    .replace(/[^A-Za-z0-9._-]/gu, (character) => `-x${character.codePointAt(0)?.toString(16) ?? "0"}`)
    .replace(/^\./u, "-x2e");
  return cleaned.length === 0 ? "unnamed" : cleaned;
};

/** A trailing slash never names anything. Stripped by hand rather than with `/\/+$/`: the regex
 * over a path a repository supplies is quadratic on a long run of slashes. */
export const withoutTrailingSlashes = (path: string): string => {
  let end = path.length;
  while (end > 0 && path.charCodeAt(end - 1) === 0x2f) end -= 1;
  return path.slice(0, end);
};

/** `<stateDir>/harnesses/<changeId>/<source>/<origin>/<id>` (no origin segment for built-in and
 * global harnesses). The path is stable across regenerations, which is what lets an existing
 * shell find the same profile on the program's next start. */
export const generatedEnvironmentDir = (
  stateDir: string,
  changeId: string,
  profile: Pick<ResolvedHarnessProfile, "source" | "origin" | "id">,
): string => {
  const segments = [
    environmentStateDir(stateDir, changeId),
    safeSegment(profile.source),
    ...(profile.origin === undefined ? [] : [safeSegment(profile.origin)]),
    safeSegment(profile.id),
  ];
  return segments.join("/");
};

/** The generated state of one change: everything under it goes when the change is archived. */
export const environmentStateDir = (stateDir: string, changeId: string): string =>
  [withoutTrailingSlashes(stateDir), "harnesses", safeSegment(changeId)].join("/");
