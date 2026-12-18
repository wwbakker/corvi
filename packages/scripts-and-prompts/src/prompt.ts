/** The prompt file vocabulary: one Markdown file per prompt (`<name>.prompt.md`), YAML frontmatter
 * for where it goes, the body for the text the agent is sent.
 *
 * Parsing is pure and total: a file is either one well-formed `Prompt` or a list of reasons it is
 * not. A malformed file is skipped by discovery with those reasons — it never takes the menu down. */
import { Result, Schema } from "effect";

import { PromptTarget } from "@corvi/contracts/scripts-and-prompts";
import type { ChangePhase } from "@corvi/contracts/changes";
import { booleanField, readCommon, type InvalidFile } from "./common.ts";

/** One configured prompt: text for an agent, where it goes, and whether Enter follows. */
export type Prompt = {
  /** How the menu names it. */
  readonly label: string;
  /** The agent you are on (`active`), the window an agent runs in (`agent`), or a new window. */
  readonly target: PromptTarget;
  /** What a started window runs — required for a prompt into a new window (otherwise the text
   * would land in a shell), the fallback for `agent` with none running. No default: without it,
   * an `agent` prompt with no agent running has no window to go to. */
  readonly start?: string;
  /** Press Enter after pasting. Without it the text waits in the agent's editor. */
  readonly submit: boolean;
  /** When the prompt is offered; absent means every phase. */
  readonly phases?: readonly ChangePhase[];
  /** Whether it is offered at all; `enabled: false` turns it off without deleting it. */
  readonly enabled: boolean;
  /** The text. */
  readonly body: string;
};

const invalid = (...reasons: string[]): Result.Result<Prompt, InvalidFile> => Result.fail({ reasons });

const isTarget = Schema.is(PromptTarget);

/** Parse one prompt file. Unknown frontmatter keys are tolerated, but every key this vocabulary
 * knows is checked, and a script's fields that would change what happens (`notify`, `keepOpen`,
 * `onCreate`) are refused rather than ignored. */
export const parsePromptFile = (text: string): Result.Result<Prompt, InvalidFile> => {
  const read = readCommon(text);
  if (read === undefined) return invalid("missing or unparseable YAML frontmatter");
  const { fields, reasons } = read;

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

  const submit = booleanField(fields["submit"], false);
  if (submit === undefined) reasons.push("submit: a boolean");

  // A script's fields: harmless when they say what a prompt does anyway, refused otherwise.
  const notify = fields["notify"];
  if (notify !== undefined && notify !== false) reasons.push("notify: applies to scripts");
  if (fields["keepOpen"] === true) reasons.push("keepOpen: applies to scripts");
  if (fields["onCreate"] === true) reasons.push("onCreate: applies to a script with target: new");

  if (reasons.length > 0 || !read.common || !target || submit === undefined) return invalid(...reasons);
  if (target === "new" && !start) return invalid("start: required, or the prompt would land in a shell");

  const { label, phases, enabled, body } = read.common;
  return Result.succeed({ label, target, start, submit, phases, enabled, body });
};
