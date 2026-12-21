/** The harness vocabulary shared by the server and the browser: the program a harness is, the
 * four scopes its file can be discovered in, and the mode a section chooses.
 *
 * The model that parses and resolves these values is `@corvi/agents/harness-profile` and
 * `@corvi/agents/harness-profile-discovery`; this file is what both sides of the wire agree on. */
import { RunnerTarget } from "./runners.ts";
import { Schema } from "effect";

import { TerminalWindowSchema } from "./api.ts";
import { ConfigFileSourceSchema } from "./configFiles.ts";
import { HarnessId } from "./transcripts.ts";

/** A harness: the program a pane runs, by its id in the server's registry. */
export const Harness = HarnessId;
export type Harness = HarnessId;

/** Where a harness profile file was discovered. Built-in files ship with Corvi; a repository file lives
 * in one of the change's checkouts. */
export const HarnessProfileSource = ConfigFileSourceSchema;
export type HarnessProfileSource = typeof HarnessProfileSource.Type;

/** Whether a section starts from everything the base agent directory offers (`all`) or from
 * nothing but what the file includes (`none`). An absent mode means "leave the section as the
 * parent left it". */
export const HarnessProfileSectionMode = Schema.Literals(["all", "none"]);
export type HarnessProfileSectionMode = typeof HarnessProfileSectionMode.Type;

/** The skills section's modes, which say which of the two sources of skills are on: the harness's
 * own and Corvi's (the workspace's and the change's checkouts'). `all` is both, `harness` the
 * program's own only, `corvi` Corvi's only, `none` neither. `include` adds a skill back from a
 * source that is off; `exclude` takes one out of a source that is on. */
export const HarnessProfileSkillsMode = Schema.Literals(["all", "harness", "corvi", "none"]);
export type HarnessProfileSkillsMode = typeof HarnessProfileSkillsMode.Type;

/** The four sections a harness profile file narrows or widens. */
export const HarnessProfileSectionName = Schema.Literals(["extensions", "skills", "packages", "mcp"]);
export type HarnessProfileSectionName = typeof HarnessProfileSectionName.Type;

/** One link of a resolved chain, nearest first, the built-in end last. */
export const HarnessProfileChainLinkSchema = Schema.Struct({
  key: Schema.String,
  id: Schema.String,
  label: Schema.String,
  source: HarnessProfileSource,
  sourceLabel: Schema.optional(Schema.String),
});
export type HarnessProfileChainLinkDto = typeof HarnessProfileChainLinkSchema.Type;

/** One discovered extension/skill/package/MCP server, its effective state and where it came
 * from. A `file` item is an include path that matched no base entry. */
export const EnvironmentItemSchema = Schema.Struct({
  name: Schema.String,
  state: Schema.Literals(["included", "excluded"]),
  origin: Schema.Literals(["inherited", "included", "excluded", "added-by-corvi"]),
  location: Schema.Literals([
    "extensions",
    "skills",
    "agents-skills",
    "settings",
    "mcp",
    "corvi",
    "corvi-skills",
    "builtin",
    "file",
  ]),
  path: Schema.optional(Schema.String),
  source: Schema.optional(Schema.String),
  byCorvi: Schema.optional(Schema.Boolean),
});
export type EnvironmentItemDto = typeof EnvironmentItemSchema.Type;

export const EnvironmentSectionSchema = Schema.Struct({
  /** The section's mode; only the skills section takes `harness` and `corvi`. */
  mode: HarnessProfileSkillsMode,
  items: Schema.Array(EnvironmentItemSchema),
});
export type EnvironmentSectionDto = typeof EnvironmentSectionSchema.Type;

/** A value that resolves but will not do what the file says. The message is the sentence the log
 * and the pane print. */
export const HarnessProfileWarningSchema = Schema.Struct({
  kind: Schema.Literals(["unknown-name", "unresolved-path", "kept-by-corvi", "unsupported-field"]),
  section: Schema.optional(HarnessProfileSectionName),
  name: Schema.optional(Schema.String),
  entry: Schema.optional(Schema.String),
  field: Schema.optional(Schema.String),
  message: Schema.String,
});
export type HarnessProfileWarningDto = typeof HarnessProfileWarningSchema.Type;

/** The generated environment as the Harnesses page shows it: the chain, what each section ends
 * up containing, the instructions and the warnings. Produced by the same plan the launch writes. */
export const HarnessProfileViewSchema = Schema.Struct({
  key: Schema.String,
  id: Schema.String,
  label: Schema.String,
  source: HarnessProfileSource,
  sourceLabel: Schema.optional(Schema.String),
  harness: Harness,
  chain: Schema.Array(HarnessProfileChainLinkSchema),
  generatedDir: Schema.String,
  model: Schema.optional(Schema.Struct({ provider: Schema.optional(Schema.String), id: Schema.String })),
  effort: Schema.optional(Schema.String),
  enabledModels: Schema.optional(Schema.Array(Schema.String)),
  instructions: Schema.Struct({
    origin: Schema.Literals(["profile", "base", "none"]),
    text: Schema.optional(Schema.String),
  }),
  sections: Schema.Struct({
    extensions: EnvironmentSectionSchema,
    skills: EnvironmentSectionSchema,
    packages: EnvironmentSectionSchema,
    mcp: EnvironmentSectionSchema,
  }),
  warnings: Schema.Array(HarnessProfileWarningSchema),
});
export type HarnessProfileViewDto = typeof HarnessProfileViewSchema.Type;

/** One discovered harness for the selectors and the page: its identity, its label, and — when it
 * resolves — the view. A broken chain carries `problem` instead. */
export const HarnessProfileSummarySchema = Schema.Struct({
  key: Schema.String,
  id: Schema.String,
  source: HarnessProfileSource,
  sourceLabel: Schema.optional(Schema.String),
  label: Schema.String,
  harness: Schema.optional(Harness),
  model: Schema.optional(Schema.String),
  effort: Schema.optional(Schema.String),
  /** Present, and `false`, only for a profile turned off: selectors leave it out unless it is
   * the one already selected. */
  enabled: Schema.optional(Schema.Literal(false)),
  /** Why the profile's harness cannot run on this machine (not installed, or turned off in
   * Settings › Harnesses), when it cannot: selectors leave it out unless it is the one already
   * selected, as they do a profile turned off. */
  unavailable: Schema.optional(Schema.String),
  /** Present, and `true`, only for a built-in a workspace's file of the same name hides: it runs
   * only where it is named by its `builtin:` key, so selectors leave it out unless it is the one
   * already selected. */
  hidden: Schema.optional(Schema.Literal(true)),
  view: Schema.optional(HarnessProfileViewSchema),
  problem: Schema.optional(Schema.String),
});
export type HarnessProfileSummaryDto = typeof HarnessProfileSummarySchema.Type;

/** Which harness a change actually uses: what the record stores (absent means the default), and
 * the default each selector falls back to (workspace, then global, then `pi`). */
export const HarnessProfileSelectionSchema = Schema.Struct({
  userHarnessProfile: Schema.optional(Schema.String),
  subagentHarnessProfile: Schema.optional(Schema.String),
  userDefault: Schema.String,
  subagentDefault: Schema.String,
  /** Why `userDefault` is another harness's built-in here: the default harness is turned off or
   * not installed, so the first one that can run answers instead. Absent when the default is
   * configured, or is the default harness's. */
  userDefaultNote: Schema.optional(Schema.String),
  /** The same, for `subagentDefault`. */
  subagentDefaultNote: Schema.optional(Schema.String),
});
export type HarnessProfileSelectionDto = typeof HarnessProfileSelectionSchema.Type;

export const HarnessProfileListResponseSchema = Schema.Struct({
  harnessProfiles: Schema.Array(HarnessProfileSummarySchema),
  skipped: Schema.Array(Schema.Struct({ key: Schema.String, reasons: Schema.Array(Schema.String) })),
  selection: HarnessProfileSelectionSchema,
});
export type HarnessProfileListResponseDto = typeof HarnessProfileListResponseSchema.Type;

/** A session a new harness window resumes instead of starting one: the harness it belongs to,
 * which must be the profile's, and the id that harness resumes it by. */
export const ResumeHarnessSessionSchema = Schema.Struct({
  harness: HarnessId,
  sessionId: Schema.String.pipe(Schema.check(Schema.isMinLength(1))),
});
export type ResumeHarnessSessionDto = typeof ResumeHarnessSessionSchema.Type;

/** A new harness window: which harness profile to start, and where. With `resume`, the window
 * resumes that session; `directory` is then the directory it ran in. */
export const OpenHarnessWindowSchema = Schema.Struct({
  harnessProfile: Schema.String,
  directory: Schema.optional(Schema.String),
  resume: Schema.optional(ResumeHarnessSessionSchema),
  /** Where the window is asked to run, over the change's and the settings' own. */
  runner: Schema.optional(RunnerTarget),
});
export type OpenHarnessWindowDto = typeof OpenHarnessWindowSchema.Type;

/** A new window's pane, and the change's windows as they now are. A create answers with the list
 * the page applies, the same way a window action does: the page never has to read the list back to
 * learn about a window it just opened. */
export const HarnessWindowResponseSchema = Schema.Struct({
  window: Schema.String,
  windows: Schema.Array(TerminalWindowSchema),
});
export type HarnessWindowResponseDto = typeof HarnessWindowResponseSchema.Type;

/** The harnesses a selector may offer for a scope, without resolved views: settings and the
 * wizard need keys, labels and problems, not a generated directory per entry. */
export const HarnessProfileChoicesResponseSchema = Schema.Struct({
  harnessProfiles: Schema.Array(HarnessProfileSummarySchema),
  skipped: Schema.Array(Schema.Struct({ key: Schema.String, reasons: Schema.Array(Schema.String) })),
});
export type HarnessProfileChoicesResponseDto = typeof HarnessProfileChoicesResponseSchema.Type;

/** One harness as the server that runs it knows it: what it is, what it takes, and whether it can
 * be offered here. The page and the CLI learn the harnesses from this list, never by name. */
export const HarnessCatalogEntrySchema = Schema.Struct({
  id: HarnessId,
  label: Schema.String,
  /** The program its launches run. */
  program: Schema.String,
  /** Its built-in harness profile's key (`builtin:<id>`). */
  builtinProfile: Schema.String,
  /** Whether it is the harness a change runs when nothing names one. */
  default: Schema.Boolean,
  /** The effort levels it passes, `none` when it takes none, `any` when every level reaches it. */
  efforts: Schema.Union([Schema.Array(Schema.String), Schema.Literals(["none", "any"])]),
  /** Whether a session of it can be resumed by id. */
  resumes: Schema.Boolean,
  /** What it does with skills: takes Corvi's and can hide its own (`corvi`), takes Corvi's but
   * keeps its own on (`corvi-keeps-own`), or takes none of Corvi's (`none`). */
  skills: Schema.Literals(["corvi", "corvi-keeps-own", "none"]),
  /** Whether its program is on the PATH a pane on this machine gets. */
  installed: Schema.Boolean,
  /** Where the program was found, when it was. */
  programPath: Schema.optional(Schema.String),
  /** Whether it is on in Settings › Harnesses (`disabledHarnesses`). */
  enabled: Schema.Boolean,
  /** Why it is not offered, when it is not: not installed, or turned off. */
  unavailable: Schema.optional(Schema.String),
});
export type HarnessCatalogEntryDto = typeof HarnessCatalogEntrySchema.Type;

export const HarnessCatalogResponseSchema = Schema.Struct({
  harnesses: Schema.Array(HarnessCatalogEntrySchema),
  /** Why the entry marked `default` is not the first harness: that one cannot run here. */
  defaultNote: Schema.optional(Schema.String),
});
export type HarnessCatalogResponseDto = typeof HarnessCatalogResponseSchema.Type;
