/** What a resolved profile becomes as a Pi agent directory — pure, over a base agent directory
 * already read.
 *
 * The plan is the single answer the launch writes and the Harnesses page shows: the same
 * `EnvironmentGenerationPlan` carries the generated `settings.json`, `mcp.json` and `AGENTS.md`, the
 * shared-state links, and the resolved view (chain, every extension/skill/package/MCP server with
 * its effective state and why, and the warnings). Page and launch cannot disagree because they
 * are one call.
 *
 * Pi 1.6.0 notes the generator encodes:
 *
 * - a generated agent directory discovers neither `<agent-dir>/extensions` nor
 *   `<agent-dir>/skills`; listing a directory or an item adds it;
 * - `~/.agents/skills` is always discovered from HOME, so an agent-directory-only selection
 *   turns it off with `!<home>/.agents/skills/*` and re-adds an included skill with `+<path>`;
 * - `-<absolute path>` removes an exact discovered item, `!<glob>` a set;
 * - `!**` followed by `+path` does not work, so the section is disabled with `!<dir>/*`.
 *
 * The base agent directory contributes what a default Pi start would: the entries under its
 * `extensions/` and `skills/`, the `packages` in its `settings.json`, the servers in its
 * `mcp.json`, and its `AGENTS.md`. Corvi's own extension is added by every profile unless the
 * file excludes it by the name `corvi`.
 *
 * Paths use `/` on purpose: Corvi's server runs on macOS and Linux, and this module stays free of
 * `node:path` so the browser can import the view types.
 */
import { Schema } from "effect";

import type { Harness, HarnessProfileSectionMode } from "@corvi/contracts/harness-profiles";
import type { HarnessProfileWarning, ResolvedHarnessProfile } from "./harnessProfileDiscovery.ts";

/** Corvi's extension, by the name a profile file excludes it with. */
export const CORVI_EXTENSION_NAME = "corvi";

/** How a shared name is linked. A `file` is the user's own (configuration Pi only reads), linked
 * only while the base has it. A `state-file` is one Pi writes itself (credentials, the model
 * store, trust), linked even before the base has it: Pi writes through the link, so the file it
 * creates lands in the base and is shared from the first write. A `directory` is created in the
 * base and always linked. */
export type SharedStateKind = "file" | "state-file" | "directory";

/** The files and directories a generated agent directory links to the base agent directory, so
 * credentials, model configuration, trust, sessions and packages stay shared with every other
 * profile. */
export const SHARED_STATE_NAMES: readonly { readonly name: string; readonly kind: SharedStateKind }[] = [
  { name: "auth.json", kind: "state-file" },
  { name: "mcp-auth.json", kind: "state-file" },
  { name: "models.json", kind: "file" },
  { name: "models-store.json", kind: "state-file" },
  { name: "trust.json", kind: "state-file" },
  { name: "keybindings.json", kind: "file" },
  { name: "SYSTEM.md", kind: "file" },
  { name: "APPEND_SYSTEM.md", kind: "file" },
  { name: "sessions", kind: "directory" },
  { name: "npm", kind: "directory" },
  { name: "themes", kind: "directory" },
  { name: "prompts", kind: "directory" },
  { name: "bin", kind: "directory" },
];

/** One entry under the base agent directory's `extensions/` or `skills/`. */
export type EnvironmentDirectoryItem = {
  readonly name: string;
  readonly path: string;
  readonly location: "extensions" | "skills" | "agents-skills";
};

/** One package declared by the base `settings.json`, with the entry as written so a selected
 * package keeps its object form. */
export type EnvironmentPackageItem = {
  readonly name: string;
  readonly source: string;
  readonly entry: string | Readonly<Record<string, unknown>>;
};

/** What the base agent directory offers, read before planning. */
export type EnvironmentCatalogs = {
  readonly extensions: readonly EnvironmentDirectoryItem[];
  readonly skills: readonly EnvironmentDirectoryItem[];
  readonly packages: readonly EnvironmentPackageItem[];
  readonly mcp: readonly string[];
};

/** The absolute paths the plan resolves names and relative entries against. `agentDir` is the
 * base `~/.pi/agent` (or `PI_CODING_AGENT_DIR`); `corviExtension` is this checkout's
 * `integrations/pi/src`. */
export type EnvironmentBasePaths = {
  readonly agentDir: string;
  readonly extensionsDir: string;
  readonly skillsDir: string;
  readonly homeDir: string;
  readonly homeSkillsDir: string;
  readonly corviExtension: string;
};

/** The base state the plan starts from. `present` says whether a directory could be listed, so
 * an agent directory that has none is not named in the generated settings. */
export type EnvironmentBase = {
  readonly paths: EnvironmentBasePaths;
  readonly present: {
    readonly extensionsDir: boolean;
    readonly skillsDir: boolean;
  };
  readonly settings: Readonly<Record<string, unknown>>;
  readonly mcp: Readonly<Record<string, unknown>>;
  readonly agentsMd?: string;
  /** Whether the base has an `AGENTS.override.md`; the link is only made when it does. */
  readonly agentsOverride?: boolean;
  readonly catalogs: EnvironmentCatalogs;
};

/** The scope roots a relative `include`/`exclude` path resolves against: the global config
 * directory, a workspace's config directory, or a checkout root. */
export type HarnessProfileScopeRoots = {
  readonly global: string;
  readonly workspaces: readonly { readonly id: string; readonly dir: string }[];
  readonly repositories: readonly { readonly name: string; readonly dir: string }[];
};

/** The scope root of a discovered profile, or `undefined` for a built-in. */
export const harnessProfileScopeRoot = (
  profile: Pick<ResolvedHarnessProfile, "source" | "origin">,
  roots: HarnessProfileScopeRoots,
): string | undefined => {
  switch (profile.source) {
    case "global":
      return roots.global;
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
 * directory declared. */
export type EnvironmentItemOrigin = "inherited" | "included" | "excluded" | "added-by-corvi";

export type EnvironmentItemLocation =
  "extensions" | "skills" | "agents-skills" | "settings" | "mcp" | "corvi" | "builtin" | "file";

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
  readonly mode: HarnessProfileSectionMode;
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

export type EnvironmentSharedState = {
  readonly name: string;
  readonly target: string;
  readonly kind: SharedStateKind;
};

/** Everything the writer needs, and the view the page shows. */
export type EnvironmentGenerationPlan = {
  readonly dir: string;
  readonly settingsJson: string;
  readonly mcpJson: string;
  /** The generated `AGENTS.md`; absent means the profile and the base both have none. */
  readonly agentsMd?: string;
  readonly sharedState: readonly EnvironmentSharedState[];
  readonly view: EnvironmentView;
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

// --- Path helpers ----------------------------------------------------------------------------

/** One directory name, with anything that could leave the tree or confuse a separator replaced.
 * A change id, workspace id, repository name and profile id are already file-shaped; this keeps a
 * foreign one from writing outside the state directory. */
