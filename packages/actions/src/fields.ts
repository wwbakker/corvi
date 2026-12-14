/** The action file's fields, declared once for the page that edits them (its documentation panel, its form and its text editor's completion and lint): what each field is for,
 * the values it takes, and what an absent one means.
 *
 * The vocabulary this describes is `./model`'s, and the two cannot drift: the entries are keyed
 * by `Action`'s fields (the `satisfies` below fails to compile when the vocabulary learns a
 * field this has not documented, or vice versa), and the possible values are read from the
 * contracts schemas (`ActionKind`, `ActionTarget`, `ChangePhase`) rather than retyped. The
 * words are the manual's (`docs/manual/configuration.md`), so the panel, the parser and the
 * manual answer with one voice.
 *
 * Pure and browser-safe: this is data and the schemas it names, nothing else — the editor's
 * documentation panel renders it (`packages/ui-corvi/src/actions/ActionDocs.tsx`). */
import type { Action } from "./model.ts";
import { ActionKind, ActionTarget } from "@corvi/contracts/actions";
import { ChangePhase } from "@corvi/contracts/changes";
import { fieldSpecs, type FieldEntry, type FieldSpec } from "@corvi/markdown/fields";

/** The possible values as the schema states them. */
const kinds: readonly string[] = ActionKind.literals;
const targets: readonly string[] = ActionTarget.literals;
const phases: readonly string[] = ChangePhase.literals;

/** The documentation, one entry per field of `Action` — keyed by the vocabulary itself, so the
 * compiler is the pin: a field `./model` learns must be documented here, and an entry for a
 * field the vocabulary does not have cannot exist. Declared in reading order. */
const documented = {
  label: {
    required: true,
    about: "How the menu names it.",
    input: { kind: "text", note: "free text" },
  },
  kind: {
    required: false,
    about:
      "What it delivers: text for an agent, or a shell command. The file's extension says it (.prompt.md, .script.md): leave it out, or say the same.",
    input: { kind: "choice", choices: kinds },
  },
  target: {
    required: false,
    about:
      "Where it goes: the pane you are on (active), the window an agent runs in (agent), or a new window (new). A command cannot target an agent window.",
    input: { kind: "choice", choices: targets },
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
    about:
      "Prompt only: press Enter after pasting. Without it the text waits in the agent's editor. A command always submits.",
    input: { kind: "toggle" },
    defaultValue: "false",
  },
  phases: {
    required: false,
    about: "When the action is offered: a list of the change's phases.",
    input: { kind: "choices", choices: phases },
    defaultValue: "every phase",
  },
  notify: {
    required: false,
    about:
      "Command only: let the command call you when it ends, or with on-failure only when it fails. A failed run keeps its window; true also keeps a successful one's, unless keepOpen is false.",
    input: { kind: "choice", choices: ["false", "true", "on-failure"] },
    defaultValue: "false",
  },
  keepOpen: {
    required: false,
    about:
      "Command only: freeze the pane over its output instead of closing the window at the end. Turned off with notify on (or on-failure), the window closes when the command succeeds and stays when it fails.",
    input: { kind: "toggle", follows: "notify" },
    defaultValue: "on when notify is true",
  },
  onCreate: {
    required: false,
    about:
      "Command into a new window only: also run it once by itself when a change is created, after its checkouts are made — to set a fresh worktree up.",
    input: { kind: "toggle" },
    defaultValue: "false",
  },
  enabled: {
    required: false,
    about:
      "Whether the action is offered. Turned off, it leaves the menu but still shadows the less specific files of its id.",
    input: { kind: "toggle" },
    defaultValue: "true",
  },
  body: {
    required: false,
    about: "What the action says or runs: everything below the frontmatter.",
    input: {
      kind: "body",
      note: "free text — {id}, {title}, {branch}, {plan}, {state}, {dir}, {repos} and {checkout} (a repository action's own checkout) are filled in when the action runs",
    },
  },
} satisfies Record<keyof Action, FieldEntry>;

export const actionFields: readonly FieldSpec[] = fieldSpecs(documented);
