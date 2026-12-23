/** The script and prompt files' fields, declared once for the page that edits them (its
 * documentation panel, its form and its text editor's completion and lint): what each field is
 * for, the values it takes, and what an absent one means.
 *
 * The vocabularies this describes are `./script`'s and `./prompt`'s, and they cannot drift: each
 * table is keyed by its type's fields (the `satisfies` below fails to compile when the vocabulary
 * learns a field this has not documented, or vice versa), and the possible values are read from
 * the contracts schemas (`ScriptTarget`, `PromptTarget`, `ChangePhase`) rather than retyped. The
 * words are the manual's (`docs/manual/configuration.md`), so the panel, the parser and the manual
 * answer with one voice.
 *
 * Pure and browser-safe: this is data and the schemas it names, nothing else. */
import type { Prompt } from "./prompt.ts";
import type { Script } from "./script.ts";
import { PromptTarget, ScriptTarget } from "@corvi/contracts/scripts-and-prompts";
import { ChangePhase } from "@corvi/contracts/changes";
import { BackendKind } from "@corvi/contracts/runners";
import { fieldSpecs, type FieldEntry, type FieldSpec } from "@corvi/markdown/fields";

const phases: readonly string[] = ChangePhase.literals;

const label = {
  required: true,
  about: "How the menu names it.",
  input: { kind: "text", note: "free text" },
} satisfies FieldEntry;

const phasesEntry = (what: string): FieldEntry =>
  ({
    required: false,
    about: `When the ${what} is offered: a list of the change's phases.`,
    input: { kind: "choices", choices: phases },
    defaultValue: "every phase",
  }) satisfies FieldEntry;

const enabledEntry = (what: string): FieldEntry =>
  ({
    required: false,
    about: `Whether the ${what} is offered. Turned off, it leaves the menu but still shadows the less specific files of its id.`,
    input: { kind: "toggle" },
    defaultValue: "true",
  }) satisfies FieldEntry;

const PLACEHOLDERS = "{id}, {title}, {branch}, {plan}, {state}, {dir}, {repos} and {checkout}";

/** A script's fields, in reading order. */
const scriptDocumented = {
  label,
  target: {
    required: false,
    about: "Where it runs: the shell you are on (active), or a new window of its own (new).",
    input: { kind: "choice", choices: ScriptTarget.literals },
    defaultValue: "active",
  },
  phases: phasesEntry("script"),
  notify: {
    required: false,
    about:
      "Let the command call you when it ends, or with on-failure only when it fails. A failed run keeps its window; true also keeps a successful one's, unless keepOpen is false.",
    input: { kind: "choice", choices: ["false", "true", "on-failure"] },
    defaultValue: "false",
  },
  keepOpen: {
    required: false,
    about:
      "Freeze the pane over its output instead of closing the window at the end. Turned off with notify on (or on-failure), the window closes when the command succeeds and stays when it fails.",
    input: { kind: "toggle", follows: "notify" },
    defaultValue: "on when notify is true",
  },
  onCreate: {
    required: false,
    about:
      "Into a new window only: also run it once by itself when a change is created, after its checkouts are made — to set a fresh worktree up.",
    input: { kind: "toggle" },
    defaultValue: "false",
  },
  enabled: enabledEntry("script"),
  pool: {
    required: false,
    about:
      "Into a new window only: the pool it runs in, as <machine>/<pool>, or <machine> for its first. One the workspace may not use is refused.",
    input: { kind: "text", note: "a machine's name, or <machine>/<pool>" },
    defaultValue: "where the change's terminals run",
  },
  backend: {
    required: false,
    about:
      "Into a new window only: run it directly on the machine (host) or in a container there (container). A container needs every checkout of the change to be a clone.",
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
    about: "The shell command: everything below the frontmatter.",
    input: {
      kind: "body",
      note: `a shell command — ${PLACEHOLDERS} (a repository script's own checkout) are filled in, shell-quoted, when it runs`,
    },
  },
} satisfies Record<keyof Script, FieldEntry>;

/** A prompt's fields, in reading order. */
const promptDocumented = {
  label,
  target: {
    required: false,
    about:
      "Where it goes: the agent you are on (active), the window an agent runs in (agent), or a new window (new).",
    input: { kind: "choice", choices: PromptTarget.literals },
    defaultValue: "active",
  },
  start: {
    required: false,
    about:
      "What a started window runs. Required for a prompt into a new window — otherwise the text would land in a shell. The fallback for an agent window with none running; without it, such a prompt has nowhere to go.",
    input: { kind: "text", note: "a shell command line" },
    defaultValue: "none",
  },
  submit: {
    required: false,
    about: "Press Enter after pasting. Without it the text waits in the agent's editor.",
    input: { kind: "toggle" },
    defaultValue: "false",
  },
  phases: phasesEntry("prompt"),
  enabled: enabledEntry("prompt"),
  body: {
    required: false,
    about: "What the agent is sent: everything below the frontmatter.",
    input: {
      kind: "body",
      note: `free text — ${PLACEHOLDERS} (a repository prompt's own checkout) are filled in when it is sent`,
    },
  },
} satisfies Record<keyof Prompt, FieldEntry>;

export const scriptFields: readonly FieldSpec[] = fieldSpecs(scriptDocumented);
export const promptFields: readonly FieldSpec[] = fieldSpecs(promptDocumented);
