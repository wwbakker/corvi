/** The workflow step file's fields, declared once for the page that edits them: its
 * documentation panel, its form and its text editor's completion and lint.
 *
 * The vocabulary this describes is `./model`'s `WorkflowStepTemplate`, and the two cannot drift:
 * the entries are keyed by its fields (`instructions` is the body, and is documented as `body`),
 * and the possible values come from the contracts schemas rather than being retyped.
 *
 * Pure and browser-safe: this is data and the schemas it names, nothing else. */
import { WorkflowStepKind, WorkflowStepPhase } from "@corvi/contracts/change-workflow";
import { fieldSpecs, type FieldEntry, type FieldSpec } from "@corvi/markdown/fields";

import type { WorkflowStepTemplate } from "./model.ts";

/** Keyed by the step's own fields, with its instructions as the file's body. */
type Documented = Record<Exclude<keyof WorkflowStepTemplate, "instructions"> | "body", FieldEntry>;

const documented = {
  label: {
    required: true,
    about: "What the step is called on the canvas, in the step button and in the agent's guide.",
    input: { kind: "text", note: "any text" },
  },
  kind: {
    required: false,
    about: "Who may finish the step: the agent or the user, or only the user.",
    input: { kind: "choice", choices: WorkflowStepKind.literals },
    defaultValue: "agent",
  },
  halt: {
    required: false,
    about:
      "Halt before entering: a workflow arriving here waits until the user says continue. Dropping a step copies it, so editing this file changes workflows made afterwards, not running ones.",
    input: { kind: "toggle" },
    defaultValue: "false",
  },
  phase: {
    required: false,
    about:
      "The change's phase while the workflow is at this step: arriving here — a finished step's move, a jump, an attach — moves the change to it. Without it the phase is left alone.",
    input: { kind: "choice", choices: WorkflowStepPhase.literals },
  },
  outcomes: {
    required: false,
    about:
      "The results the step can finish with. Each workflow connects them: an arrow says where one leads, and several may lead to the same step or to the end. The instructions say when to pick which. Without any, the step is just done, unless a workflow names its arrows itself.",
    input: { kind: "list", note: "a name, such as approved" },
  },
  enabled: {
    required: false,
    about:
      "Whether the library offers the step. Turned off, it leaves the toolbox and `workflow library` but still shadows the less specific files of its id; workflows that already copied it are unaffected.",
    input: { kind: "toggle" },
    defaultValue: "true",
  },
  body: {
    required: false,
    about:
      "The step's instructions: everything below the frontmatter. Placeholders like {plan} and {id} are filled when the agent reads it.",
    input: {
      kind: "body",
      note: "free Markdown — {id}, {title}, {branch}, {plan}, {state}, {dir} and {repos}",
    },
  },
} satisfies Documented;

export const workflowStepFields: readonly FieldSpec[] = fieldSpecs(documented);
