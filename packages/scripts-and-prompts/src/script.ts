/** The script file vocabulary: one Markdown file per script (`<name>.script.md`), YAML frontmatter
 * for where and how it runs, the body for the shell command.
 *
 * Parsing is pure and total: a file is either one well-formed `Script` or a list of reasons it is
 * not. A malformed file is skipped by discovery with those reasons — it never takes the menu down,
 * and the reasons are what a log line should say. */
import { Result, Schema } from "effect";

import { ScriptTarget } from "@corvi/contracts/scripts-and-prompts";
import type { ChangePhase } from "@corvi/contracts/changes";
import { readPlacementFields, type BackendKind } from "@corvi/contracts/runners";
import type { Notify } from "@corvi/terminals/model";
import { booleanField, readCommon, type InvalidFile } from "./common.ts";

export type { InvalidFile };

/** When a script's end calls you: always, never, or only when it fails — the terminals' own
 * `Notify`, which delivery hands the window as is. */
export type ScriptNotify = Notify;

/** One configured script: a shell command Corvi runs, where, and what happens when it ends. */
export type Script = {
  /** How the menu names it. */
  readonly label: string;
  /** The shell you are on (`active`), or a new window of its own. */
  readonly target: ScriptTarget;
  /** When the script is offered; absent means every phase. */
  readonly phases?: readonly ChangePhase[];
  /** Let the finished command call you — `true` whenever it ends, `"on-failure"` only when it
   * fails. A failure keeps its window; `true` also keeps a success's unless `keepOpen` is false. */
  readonly notify: ScriptNotify;
  /** Freeze the pane over its output instead of closing the window at the end. Absent, it is on only
   * with `notify: true` (`on-failure` keeps a failure's window by itself). */
  readonly keepOpen: boolean;
  /** Into a new window only: also run once by itself when a change is created, after its
   * checkouts are made — a fresh worktree's setup, say. */
  readonly onCreate: boolean;
  /** Whether it is offered at all; `enabled: false` turns it off without deleting it. */
  readonly enabled: boolean;
  /** Into a new window only: the pool that window runs in, over what the change says: `<machine>/<pool>`, or
   * `<machine>` for its first. Absent means the change's. */
  readonly pool?: string;
  /** Into a new window only: the backend that window runs on, over what the change says. Absent
   * means the change's. */
  readonly backend?: BackendKind;
  /** The container profile a `container` backend uses, by name; naming one asks for a container. */
  readonly container?: string;
  /** The shell command. */
  readonly body: string;
};

const invalid = (...reasons: string[]): Result.Result<Script, InvalidFile> => Result.fail({ reasons });

const isTarget = Schema.is(ScriptTarget);

/** Parse one script file. Unknown frontmatter keys are tolerated, but every key this vocabulary
 * knows is checked, and contradictions (a script that submits, or targets an agent) are refused
 * rather than ignored. */
export const parseScriptFile = (text: string): Result.Result<Script, InvalidFile> => {
  const read = readCommon(text);
  if (read === undefined) return invalid("missing or unparseable YAML frontmatter");
  const { fields, reasons } = read;

  const rawTarget = fields["target"];
  const target = rawTarget === undefined ? "active" : isTarget(rawTarget) ? rawTarget : undefined;
  if (rawTarget === "agent") reasons.push("target: a script cannot target an agent window");
  else if (target === undefined) reasons.push("target: must be active or new");

  if (fields["submit"] === true) reasons.push("submit: applies to prompts; a script always submits");

  const rawNotify = fields["notify"];
  const notify: ScriptNotify | undefined =
    rawNotify === undefined
      ? false
      : typeof rawNotify === "boolean" || rawNotify === "on-failure"
        ? rawNotify
        : undefined;
  if (notify === undefined) reasons.push("notify: true, false or on-failure");

  const rawKeepOpen = fields["keepOpen"];
  const keepOpen = booleanField(rawKeepOpen, notify === true);
  if (keepOpen === undefined) reasons.push("keepOpen: a boolean");

  const onCreate = booleanField(fields["onCreate"], false);
  if (onCreate === undefined) reasons.push("onCreate: a boolean");

  const placed = readPlacementFields(fields, reasons);
  // The shell you are on already runs somewhere.
  if (Object.keys(placed).length > 0 && target === "active")
    reasons.push("pool, backend, container: apply to a script with target: new");

  if (
    reasons.length > 0 ||
    !read.common ||
    !target ||
    notify === undefined ||
    keepOpen === undefined ||
    onCreate === undefined
  ) {
    return invalid(...reasons);
  }
  // Nobody is at the change when it is created: no window to be on.
  if (onCreate && target !== "new") return invalid("onCreate: applies to a script with target: new");

  const { label, phases, enabled, body } = read.common;
  return Result.succeed({
    label,
    target,
    phases,
    notify,
    keepOpen,
    onCreate,
    enabled,
    ...placed,
    body,
  });
};
