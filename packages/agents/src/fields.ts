/** The subagent profile's fields, declared once for the page that edits them (its documentation panel, its form and its text editor's completion and lint): what each field is
 * for, the values it takes, and what an absent one means. The harness profile's fields are the
 * same vocabulary with the two profile-specific entries left out.
 *
 * `harness` names the program in both file kinds, by its id in Corvi's harness registry (Settings ›
 * Harnesses lists them); `basedOnHarnessProfile` names the harness profile a file is layered on. One
 * key, one meaning.
 *
 * The vocabulary this describes is `@corvi/agents/subagent-profile`'s and `@corvi/agents/harness-profile`'s, and the
 * two cannot drift: the entries are keyed by those types (the `satisfies` below fails to compile
 * when the vocabulary learns a field this has not documented, or vice versa), and the possible
 * values are read from the contracts schemas rather than retyped. The words are the manual's
 * (`docs/manual/configuration.md`), so the panel, the parser and the manual answer with one
 * voice.
 *
 * Pure and browser-safe: this is data and the schemas it names, nothing else. */
import type { SubagentProfile } from "./subagentProfile.ts";
import { SUBAGENT_EFFORTS } from "./subagentProfile.ts";
import type { HarnessProfile } from "./harnessProfileFile.ts";
import { ChangePhase } from "@corvi/contracts/changes";
import { BackendKind } from "@corvi/contracts/runners";
import { HarnessProfileSectionMode, HarnessProfileSkillsMode } from "@corvi/contracts/harness-profiles";
import { fieldSpecs, type FieldEntry, type FieldSpec } from "@corvi/markdown/fields";

const phases: readonly string[] = ChangePhase.literals;
const sectionModes: readonly string[] = HarnessProfileSectionMode.literals;
const skillsModes: readonly string[] = HarnessProfileSkillsMode.literals;

/** The entries both file kinds share. The subagent page and the Harness profiles page render the
 * same words for them, so a field cannot mean two things in two places. */
const shared = {
  model: {
    required: false,
    about:
      "The model passed to the harness. An id the harness does not know fails at first launch, not here — model catalogs change.",
    input: { kind: "text", note: "a model id, e.g. zai/glm-5.3-flash" },
    defaultValue: "the harness profile's own default",
  },
  effort: {
    required: false,
    about:
      "How hard the harness thinks, mapped to the harness's own setting. A level a harness does not take is a warning on the profile.",
    input: { kind: "choice", choices: [...SUBAGENT_EFFORTS] },
    defaultValue: "the harness profile's own default",
  },
  enabledModels: {
    required: false,
    about: "The model ids a session may switch between, for a harness whose environment Corvi generates.",
    input: { kind: "list", note: "a model id" },
    defaultValue: "the harness profile's own list",
  },
  instructions: {
    required: false,
    about: "Markdown that replaces the base AGENTS.md instructions; an empty value clears them.",
    input: { kind: "text", note: "free Markdown", multiline: true },
    defaultValue: "the harness profile's instructions",
  },
  extensions: {
    required: false,
    about:
      "Which extensions to load, for a harness whose environment Corvi generates. `mode: all|none` replaces the harness profile's section; `include`/`exclude` names add to its lists.",
    input: { kind: "section", modes: sectionModes, note: "include and exclude name extensions" },
    defaultValue: "the harness profile's section",
  },
  skills: {
    required: false,
    about:
      "Which skills the pane gets: the harness's own, Corvi's (the workspace's and the change's repositories'), both or neither. `mode: all|harness|corvi|none` replaces the harness profile's section (`all`, both, is the default); `include` adds a skill back from a source that is off, `exclude` takes one out. A harness that cannot hide its own skills keeps them, with a warning, under `corvi` and `none`.",
    input: { kind: "section", modes: skillsModes, note: "include and exclude name skills" },
    defaultValue: "the harness profile's section",
  },
  packages: {
    required: false,
    about:
      "Which packages to load. `mode: all|none` replaces the harness profile's section; `include`/`exclude` names add to its lists.",
    input: { kind: "section", modes: sectionModes, note: "include and exclude name packages" },
    defaultValue: "the harness profile's section",
  },
  mcp: {
    required: false,
    about:
      "Which MCP servers to load. `mode: all|none` replaces the harness profile's section; `include`/`exclude` names add to its lists.",
    input: { kind: "section", modes: sectionModes, note: "include and exclude name MCP servers" },
    defaultValue: "the harness profile's section",
  },
} satisfies Record<string, FieldEntry>;

/** The documentation, one entry per field of `SubagentProfile` — keyed by the vocabulary itself,
 * so the compiler is the pin. Declared in reading order. */
const documented = {
  label: {
    required: true,
    about: "How the Subagents page and the menu name it.",
    input: { kind: "text", note: "free text" },
  },
  harness: {
    required: false,
    about:
      "The program this subagent runs, by its harness id (Settings › Harnesses lists them). It must agree with the harness profile it is based on; a value that disagrees is an error.",
    input: { kind: "text", note: "a harness id" },
    defaultValue: "the harness profile's own program",
  },
  basedOnHarnessProfile: {
    required: false,
    about:
      "The harness profile this subagent is layered on, by id (`subagents-base`) or key (`workspace:subagents-base`). Its environment comes from that profile; this file's fields overlay it.",
    input: { kind: "text", note: "a harness profile id or key, e.g. subagents-base" },
    defaultValue:
      "the change's subagent selector, then the settings default, then the default harness's own profile (the workspace's copy of its built-in, or the built-in)",
  },
  ...shared,
  phases: {
    required: false,
    about: "When the profile is offered: a list of the change's phases.",
    input: { kind: "choices", choices: phases },
    defaultValue: "every phase",
  },
  enabled: {
    required: false,
    about:
      "Whether the profile is offered. Turned off, it leaves the create menu and the profile lists but still shadows the less specific files of its id.",
    input: { kind: "toggle" },
    defaultValue: "true",
  },
  pool: {
    required: false,
    about:
      "The pool a subagent of this profile runs in, as <machine>/<pool>, or <machine> for its first. One the workspace may not use is refused.",
    input: { kind: "text", note: "a machine's name, or <machine>/<pool>" },
    defaultValue: "where the change's terminals run",
  },
  backend: {
    required: false,
    about:
      "Where a subagent of this profile runs: directly on the machine (host) or in a container there (container). A container needs every checkout of the change to be a clone.",
    input: { kind: "choice", choices: BackendKind.literals },
    defaultValue: "where the change's terminals run",
  },
  container: {
    required: false,
    about:
      "The container profile a container backend uses: a .container.md file, by its name, path or key. Naming one asks for a container.",
    input: { kind: "text", note: "a container profile's name" },
    defaultValue: "the change's, then Corvi's own Containerfile",
  },
  body: {
    required: false,
    about:
      'The initial prompt: everything below the frontmatter. When it contains {prompt} the orchestrator\'s task text is substituted there; otherwise the task is appended as a final `## Task` section. With no task, {prompt} becomes "Please await your initial instructions." (a body-less profile sends that text alone).',
    input: {
      kind: "body",
      note: "free text — {id}, {title}, {branch}, {plan}, {state}, {dir}, {repos} and {prompt}",
    },
  },
} satisfies Record<keyof SubagentProfile, FieldEntry>;

export const subagentProfileFields: readonly FieldSpec[] = fieldSpecs(documented);

/** The harness profile's fields: the same vocabulary, with `basedOnHarnessProfile` naming the
 * profile this file inherits from and the body free notes rather than a task. */
const documentedHarness = {
  label: {
    required: true,
    about: "How the Harness profiles page and the selectors name it.",
    input: { kind: "text", note: "free text" },
  },
  harness: {
    required: false,
    about:
      "The program the environment runs, by its harness id (Settings › Harnesses lists them). Only a built-in chain end declares it; every other file inherits it, and a file that switches it is an error.",
    input: { kind: "text", note: "a harness id" },
    defaultValue: "the program of the built-in the chain ends at",
  },
  basedOnHarnessProfile: {
    required: false,
    about:
      "The harness profile this file inherits from, by id or key (`builtin:<id>`). The chain ends at one of the built-in profiles; a user file may name one by id or key.",
    input: { kind: "text", note: "a harness profile id or key" },
    defaultValue:
      "the built-in of this file's name, when a workspace's file hides one; else the default harness's built-in profile",
  },
  ...shared,
  enabled: {
    required: false,
    about:
      "Whether the selectors offer it. Turned off, it still resolves as another profile's base, and a selection that already names it keeps working.",
    input: { kind: "toggle" },
    defaultValue: "true",
  },
  body: {
    required: false,
    about: "Free-form notes for the reader. Corvi ignores the body of a harness profile file.",
    input: { kind: "body", note: "free text" },
  },
} satisfies Record<keyof (HarnessProfile & { readonly body: string }), FieldEntry>;

export const harnessProfileFields: readonly FieldSpec[] = fieldSpecs(documentedHarness);
