/** What pi's agent directory is planned from and into: the base agent directory as read, and the
 * plan the writer carries out. The view the page shows is `@corvi/agents/environment-generation`'s. */
import type { EnvironmentView } from "@corvi/agents/environment-generation";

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
