/**
 * The configuration file types: what a file is, said by its double extension and nothing else. No
 * folder name has meaning — `review/reviewer.subagent.md` is a subagent profile wherever it is.
 *
 * A file's identity is its path within its root without the type extension
 * (`agents/review/reviewer`); its name is the identity's last segment (`reviewer`). Any other file is
 * just a file. Browser-safe: the server, the CLI and the UI read the same table.
 *
 * The configuration API's wire shapes are here too: a root's index (each typed file with what it
 * says and what is wrong with it), the references to a file, and a move that rewrites them. They are
 * served by each workspace's own server, through the gateway for a remote one, like the file API.
 */
import { Schema } from "effect";

import { FileRootRefSchema } from "./files.ts";

/** The file types Corvi reads. A script is a shell command Corvi runs; a prompt is text it sends to
 * an agent. The change's menu offers both. A container profile is what a session's container is made
 * from (`@corvi/terminals/container-profiles`). A design principle and a design decision are the nodes
 * of one tree of reasons (`@corvi/principles`): a decision names what it follows from. */
export const CONFIG_FILE_TYPES = [
  "script",
  "prompt",
  "harness",
  "subagent",
  "container",
  "step",
  "workflow",
  "principle",
  "decision",
] as const;
export type ConfigFileType = (typeof CONFIG_FILE_TYPES)[number];

/** Each type's extension, the dot included. */
export const CONFIG_FILE_EXTENSIONS: Readonly<Record<ConfigFileType, string>> = {
  script: ".script.md",
  prompt: ".prompt.md",
  harness: ".harness.md",
  subagent: ".subagent.md",
  container: ".container.md",
  step: ".step.md",
  workflow: ".workflow.yaml",
  principle: ".principle.md",
  decision: ".decision.md",
};

/** How the interface names each type. */
export const CONFIG_FILE_LABELS: Readonly<Record<ConfigFileType, string>> = {
  script: "script",
  prompt: "prompt",
  harness: "harness profile",
  subagent: "subagent profile",
  container: "container profile",
  step: "workflow step",
  workflow: "workflow template",
  principle: "design principle",
  decision: "design decision",
};

const lastSegment = (path: string): string => path.slice(path.lastIndexOf("/") + 1);

/** The type a path's file name says, or none: it is just a file. A bare extension (`.step.md`, no
 * name before it) is no typed file. */
export const typeOf = (path: string): ConfigFileType | undefined => {
  const name = lastSegment(path);
  for (const type of CONFIG_FILE_TYPES) {
    const extension = CONFIG_FILE_EXTENSIONS[type];
    if (name.length > extension.length && name.endsWith(extension)) return type;
  }
  return undefined;
};

/** A typed file's identity: its path without the type extension. Undefined for any other file. */
export const identityOf = (path: string): string | undefined => {
  const type = typeOf(path);
  return type === undefined ? undefined : path.slice(0, -CONFIG_FILE_EXTENSIONS[type].length);
};

/** The last segment of an identity: what a bare-name reference names. */
export const nameOfIdentity = (identity: string): string => lastSegment(identity);

/** The path a file of `type` with `identity` has within its root. */
export const pathForIdentity = (identity: string, type: ConfigFileType): string =>
  `${identity}${CONFIG_FILE_EXTENSIONS[type]}`;

/** A checkout's configuration areas: `.corvi/` for every type but the design principles and
 * decisions, which are repository documentation and live under `docs/`. `.corvi/` is the
 * configuration's own: every path in it is. `docs/` is shared with the repository's other
 * documentation: only its files of the area's types are configuration, and no folder is a skill. The server reads a checkout's roots, the file API
 * guards their paths, and the page opens their files, all from this one table. */
export const CHECKOUT_AREAS = [
  {
    prefix: ".corvi/",
    types: CONFIG_FILE_TYPES.filter((type) => type !== "principle" && type !== "decision"),
    skills: true,
    shared: false,
  },
  { prefix: "docs/", types: ["principle", "decision"], skills: false, shared: true },
] as const satisfies readonly {
  readonly prefix: string;
  readonly types: readonly ConfigFileType[];
  readonly skills: boolean;
  /** Whether other files share the folder: then only the area's typed files are configuration. */
  readonly shared: boolean;
}[];
export type CheckoutArea = (typeof CHECKOUT_AREAS)[number];
export type CheckoutAreaPrefix = CheckoutArea["prefix"];

/** The area a checkout's path is in (the area's folder itself too), or none. */
export const checkoutAreaOf = (path: string): CheckoutArea | undefined =>
  CHECKOUT_AREAS.find((area) => path === area.prefix.slice(0, -1) || path.startsWith(area.prefix));

/** Whether a checkout's path is configuration's, where a reference must be able to name it: any
 * path in an area of its own, a file of the area's types in a shared one. */
export const holdsCheckoutConfiguration = (path: string): boolean => {
  const area = checkoutAreaOf(path);
  if (area === undefined) return false;
  if (!area.shared) return true;
  const type = typeOf(path);
  return type !== undefined && (area.types as readonly ConfigFileType[]).includes(type);
};

/** Whether a checkout's path is a configuration file of its area: a file of one of the area's
 * types, or a skill's `SKILL.md` in an area of skills. */
export const isCheckoutConfigPath = (path: string): boolean => {
  const area = checkoutAreaOf(path);
  if (area === undefined) return false;
  const type = typeOf(path);
  if (type !== undefined) return (area.types as readonly ConfigFileType[]).includes(type);
  return area.skills && path !== `${area.prefix}SKILL.md` && path.endsWith("/SKILL.md");
};

/** Why a name cannot be part of a configuration file's path, or undefined when it can: a reference
 * spells its source with `:`, so a path with one in it could not be named. */
export const configPathProblem = (path: string): string | undefined =>
  path.includes(":") ? "a configuration file's path cannot contain “:”: references use it" : undefined;

/** Where a configuration file was found: the sources, most specific first. */
export const ConfigFileSourceSchema = Schema.Literals(["builtin", "workspace", "repository"]);
export type ConfigFileSource = typeof ConfigFileSourceSchema.Type;

export const ConfigFileTypeSchema = Schema.Literals(CONFIG_FILE_TYPES);

/** One typed file of a root, as the configuration view decorates and opens it. */
export const ConfigIndexEntrySchema = Schema.Struct({
  /** Its path within the root. */
  path: Schema.String,
  type: ConfigFileTypeSchema,
  /** Its identity: the path without the type extension. */
  id: Schema.String,
  /** The key a choice stores (`workspace:agents/reviewer`). */
  key: Schema.String,
  label: Schema.optionalKey(Schema.String),
  /** Present, and false, when the file is turned off. */
  enabled: Schema.optionalKey(Schema.Literal(false)),
  /** Why it is not usable: it does not parse, or a reference in it names nothing usable. */
  problems: Schema.optionalKey(Schema.Array(Schema.String)),
  /** Worth a look, never a reason it is skipped (a reference in it that several files answer, a
   * workflow template's validator warnings). */
  warnings: Schema.optionalKey(Schema.Array(Schema.String)),
  /** A workspace's file of a shipped file's type and identity: the built-in it hides (its key),
   * and whether its text is still the shipped text. */
  shadows: Schema.optionalKey(Schema.Struct({ key: Schema.String, same: Schema.Boolean })),
  /** What the file holds, for a type whose text was asked for; absent when it cannot be read. */
  text: Schema.optionalKey(Schema.String),
});
export type ConfigIndexEntry = typeof ConfigIndexEntrySchema.Type;

/** One skill of a root: a folder with a `SKILL.md`, which Corvi hands to the harnesses that take
 * skills. It is no typed file (a folder has no extension), so it is listed beside them. */
export const ConfigSkillEntrySchema = Schema.Struct({
  /** Its folder's path within the root. */
  path: Schema.String,
  /** Its identity: the folder's path within its configuration root. */
  id: Schema.String,
  /** The name a harness knows it by: the folder's name. */
  name: Schema.String,
  key: Schema.String,
  /** What its `SKILL.md` says it is for. */
  description: Schema.optionalKey(Schema.String),
  /** Why no harness is given it. */
  problems: Schema.optionalKey(Schema.Array(Schema.String)),
  /** Worth a look: a more specific source's skill of its name is given instead. */
  warnings: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type ConfigSkillEntry = typeof ConfigSkillEntrySchema.Type;

export const ConfigIndexSchema = Schema.Struct({
  files: Schema.Array(ConfigIndexEntrySchema),
  /** The root's skills; absent when it has none. */
  skills: Schema.optionalKey(Schema.Array(ConfigSkillEntrySchema)),
});
export type ConfigIndex = typeof ConfigIndexSchema.Type;

/** One place that names a configuration file. */
export const ConfigReferenceSchema = Schema.Struct({
  /** What holds it: a configuration file, a setting, a change's own choice, or a subagent's record. */
  holder: Schema.Literals(["file", "setting", "change", "instance"]),
  /** How the question shows where it is (`review.workflow.yaml`, `harness profile default`,
   * `change fix-login`). */
  where: Schema.String,
  /** The reference as written there. */
  value: Schema.String,
  /** What it would read once the move is made, when it is rewritten. */
  rewritten: Schema.String,
});
export type ConfigReference = typeof ConfigReferenceSchema.Type;

export const ConfigReferencesSchema = Schema.Struct({ references: Schema.Array(ConfigReferenceSchema) });
export type ConfigReferences = typeof ConfigReferencesSchema.Type;

/** A rename or move of a file or folder within its root that may rewrite what names the files it
 * moves, in the same operation. */
export const ConfigMoveBodySchema = Schema.Struct({
  root: FileRootRefSchema,
  from: Schema.String,
  to: Schema.String,
  /** Rewrite every reference to the moved files; left as they are, they read as unresolved. */
  rewrite: Schema.Boolean,
  /** In a checkout, as `git mv`. */
  git: Schema.optional(Schema.Boolean),
});
export type ConfigMoveBody = typeof ConfigMoveBodySchema.Type;

/** What a move did: where the entry is now, and how many references it rewrote. */
export const ConfigMovedSchema = Schema.Struct({
  file: Schema.String,
  /** Git ignores it where it landed (a checkout). */
  ignored: Schema.optional(Schema.Boolean),
  rewritten: Schema.Number,
});
export type ConfigMoved = typeof ConfigMovedSchema.Type;

/** Whether a checkout's `.corvi/` still has the old `actions/` folder, from before scripts and
 * prompts had folders of their own. */
export const ActionsFolderSchema = Schema.Struct({ present: Schema.Boolean });
export type ActionsFolder = typeof ActionsFolderSchema.Type;

/** Move a checkout's `.corvi/actions/` apart: its scripts to `scripts/`, its prompts to `prompts/`. */
export const ActionsSplitBodySchema = Schema.Struct({ root: FileRootRefSchema });
export type ActionsSplitBody = typeof ActionsSplitBodySchema.Type;

/** What the move did, paths inside `.corvi/`: what moved where, and what stayed, with why (its
 * place is taken, or a folder on the way is a link). */
export const ActionsSplitSchema = Schema.Struct({
  moved: Schema.Array(Schema.Struct({ from: Schema.String, to: Schema.String })),
  left: Schema.Array(Schema.Struct({ path: Schema.String, why: Schema.String })),
});
export type ActionsSplit = typeof ActionsSplitSchema.Type;

/** A skill that can be copied into a workspace's configuration or a checkout's `.corvi/`: one found
 * in a program's own skill folder on the workspace's machine, or in a checkout. */
export const ImportableSkillSchema = Schema.Struct({
  /** The folder of skills it was found in, absolute: what an import names it by. */
  folder: Schema.String,
  /** How the folder is shown (`~/.claude/skills`, `orders-api/.claude/skills`). */
  folderLabel: Schema.String,
  /** Its folder's name. */
  name: Schema.String,
  description: Schema.optionalKey(Schema.String),
  /** What is wrong with its `SKILL.md`: it can still be copied, and fixed here. */
  problems: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type ImportableSkill = typeof ImportableSkillSchema.Type;

export const ImportableSkillsSchema = Schema.Struct({ skills: Schema.Array(ImportableSkillSchema) });
export type ImportableSkills = typeof ImportableSkillsSchema.Type;

/** Copy skills into a folder of a root: each named by the folder it was listed in and its name. */
export const SkillImportBodySchema = Schema.Struct({
  root: FileRootRefSchema,
  /** The folder within the root they go into (`""` for its top; `.corvi/skills` in a checkout). */
  into: Schema.String,
  skills: Schema.Array(Schema.Struct({ folder: Schema.String, name: Schema.String })),
});
export type SkillImportBody = typeof SkillImportBodySchema.Type;

/** Where each copy is, within the root. */
export const SkillImportedSchema = Schema.Struct({ paths: Schema.Array(Schema.String) });
export type SkillImported = typeof SkillImportedSchema.Type;
