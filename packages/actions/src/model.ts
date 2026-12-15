/** The action file vocabulary: one Markdown file per action, YAML frontmatter for the delivery,
 * body for the text or command.
 *
 * Parsing is pure and total: a file is either one well-formed `Action` or a list of reasons it
 * is not. A malformed file is skipped by discovery with those reasons — it never takes the menu
 * down, and the reasons are what a log line should say.
 *
 * The shape matches pi's own prompt templates (Markdown + YAML frontmatter) on purpose: the same
 * file reads as an action here and, later, could be sent as a `/name` template there. */
import { Result, Schema } from "effect";

import { ActionKind, ActionTarget } from "@corvi/contracts/actions";
import { ChangePhase } from "@corvi/contracts/changes";
import { splitFrontmatter } from "@corvi/markdown/frontmatter";
import type { Notify } from "@corvi/terminals/model";

export { splitFrontmatter };

/** When a command's end calls you: always, never, or only when it fails — the terminals' own
 * `Notify`, which delivery hands the window as is. */
export type ActionNotify = Notify;

/** One configured action: what to deliver, where, and how. */
export type Action = {
  /** How the menu names it. */
  readonly label: string;
  /** Text for an agent, or a shell command. */
  readonly kind: ActionKind;
  /** The pane you are on (`active`), the window an agent runs in (`agent`), or a new window. */
  readonly target: ActionTarget;
  /** What a started window runs — required for a prompt into a new window (otherwise the text
   * would land in a shell), the fallback for `agent` with none running. No default: without it,
   * an `agent` prompt with no agent running has no window to go to. */
  readonly start?: string;
  /** Prompt only: press Enter after pasting. Without it the text waits in the agent's editor. */
  readonly submit: boolean;
  /** When the action is offered; absent means every phase. */
  readonly phases?: readonly ChangePhase[];
  /** Command only: let the finished command call you — `true` whenever it ends, `"on-failure"` only
   * when it fails. A failure keeps its window; `true` also keeps a success's unless `keepOpen` is
   * false. */
  readonly notify: ActionNotify;
  /** Command only: freeze the pane over its output instead of closing the window at the end. Absent,
   * it follows `notify`. */
  readonly keepOpen: boolean;
  /** Command into a new window only: also run once by itself when a change is created, after its
   * checkouts are made — a fresh worktree's setup, say. */
  readonly onCreate: boolean;
  /** Whether it is offered at all; `enabled: false` turns it off without deleting it. */
  readonly enabled: boolean;
  /** The prompt text or the shell command. */
  readonly body: string;
};

/** Why a file is not an action. Every reason names a field, so a log line is useful. */
export type InvalidActionFile = {
  readonly reasons: readonly string[];
};

const invalid = (...reasons: string[]): Result.Result<Action, InvalidActionFile> => Result.fail({ reasons });

const isKind = Schema.is(ActionKind);
const isTarget = Schema.is(ActionTarget);
const isPhase = Schema.is(ChangePhase);

/** Parse one action file. Unknown frontmatter keys are tolerated — a file may carry a
 * `description` for pi and still be an action here — but every key this vocabulary knows is
 * checked, and contradictions (a command that submits) are refused rather than ignored.
 *
 * `kind` is what the file's extension says (`.script.md` a command, `.prompt.md` a prompt): then
 * a `kind:` field may be left out, and one that says otherwise is refused. Without it the field
 * decides. */
export const parseActionFile = (
  text: string,
  kindOfFile?: ActionKind,
): Result.Result<Action, InvalidActionFile> => {
  const split = splitFrontmatter(text);
  if (!split || typeof split.fields !== "object" || split.fields === null) {
    return invalid("missing or unparseable YAML frontmatter");
  }
  const fields = split.fields as Record<string, unknown>;
  const reasons: string[] = [];

  const rawLabel = fields["label"];
  const label = typeof rawLabel === "string" ? rawLabel.trim() : "";
  if (!label) reasons.push("label: required, a string");

  const rawKind = fields["kind"];
  const kind = kindOfFile ?? (isKind(rawKind) ? rawKind : undefined);
  if (kindOfFile === undefined && !kind) reasons.push("kind: must be prompt or command");
  if (kindOfFile !== undefined && rawKind !== undefined && rawKind !== kindOfFile) {
    reasons.push(
      `kind: this file is a ${kindOfFile === "command" ? "script (.script.md), a command" : "prompt (.prompt.md)"}; leave kind out or rename the file`,
    );
  }

  const rawTarget = fields["target"];
  const target = rawTarget === undefined ? "active" : isTarget(rawTarget) ? rawTarget : undefined;
  if (target === undefined) reasons.push("target: must be active, agent or new");

  const rawStart = fields["start"];
  const start =
    rawStart === undefined
      ? undefined
      : typeof rawStart === "string" && rawStart.trim() !== ""
        ? rawStart
        : undefined;
  if (rawStart !== undefined && start === undefined) reasons.push("start: a string");

  const rawSubmit = fields["submit"];
  const submit = rawSubmit === undefined ? false : typeof rawSubmit === "boolean" ? rawSubmit : undefined;
  if (submit === undefined) reasons.push("submit: a boolean");

  const rawPhases = fields["phases"];
  const phases =
    rawPhases === undefined
      ? undefined
      : Array.isArray(rawPhases) && rawPhases.every(isPhase)
        ? rawPhases
        : undefined;
  if (rawPhases !== undefined && phases === undefined) {
    reasons.push("phases: must be a list of the change's phases");
  }

  const rawNotify = fields["notify"];
  const notify: ActionNotify | undefined =
    rawNotify === undefined
      ? false
      : typeof rawNotify === "boolean" || rawNotify === "on-failure"
        ? rawNotify
        : undefined;
  if (notify === undefined) reasons.push("notify: true, false or on-failure");

  const rawKeepOpen = fields["keepOpen"];
  const keepOpen =
    rawKeepOpen === undefined ? notify === true : typeof rawKeepOpen === "boolean" ? rawKeepOpen : undefined;
  if (keepOpen === undefined) reasons.push("keepOpen: a boolean");

  const rawOnCreate = fields["onCreate"];
  const onCreate =
    rawOnCreate === undefined ? false : typeof rawOnCreate === "boolean" ? rawOnCreate : undefined;
  if (onCreate === undefined) reasons.push("onCreate: a boolean");

  const rawEnabled = fields["enabled"];
  const enabled = rawEnabled === undefined ? true : typeof rawEnabled === "boolean" ? rawEnabled : undefined;
  if (enabled === undefined) reasons.push("enabled: a boolean");

  if (
    reasons.length > 0 ||
    !kind ||
    !target ||
    submit === undefined ||
    notify === undefined ||
    keepOpen === undefined ||
    onCreate === undefined ||
    enabled === undefined
  ) {
    return invalid(...reasons);
  }

  // The contradictions below only make sense once the fields above are known good.
  if (kind === "command") {
    if (target === "agent") reasons.push("target: a command cannot target an agent window");
    if (submit) reasons.push("submit: applies to prompts; a command always submits");
  } else {
    if (notify !== false) reasons.push("notify: applies to commands");
    if (keepOpen) reasons.push("keepOpen: applies to commands");
    if (target === "new" && !start) reasons.push("start: required, or the prompt would land in a shell");
  }
  // Nobody is at the change when it is created: no agent to prompt, no window to be on.
  if (onCreate && (kind !== "command" || target !== "new")) {
    reasons.push("onCreate: applies to a command with target: new");
  }
  if (reasons.length > 0) return invalid(...reasons);

  return Result.succeed({
    label,
    kind,
    target,
    start,
    submit: kind === "prompt" && submit,
    phases,
    notify,
    keepOpen,
    onCreate,
    enabled,
    body: split.body,
  });
};
