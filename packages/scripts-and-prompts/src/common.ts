/** What a script file and a prompt file share: Markdown with YAML frontmatter, a label, the phases
 * it is offered in, and the switch that turns it off. Internal to the package. */
import { Schema } from "effect";

import { ChangePhase } from "@corvi/contracts/changes";
import { splitFrontmatter } from "@corvi/markdown/frontmatter";

/** Why a file is not a script or a prompt. Every reason names a field, so a log line is useful. */
export type InvalidFile = {
  readonly reasons: readonly string[];
};

/** The fields both kinds read, and the body. */
export type CommonFields = {
  readonly label: string;
  readonly phases?: readonly ChangePhase[];
  readonly enabled: boolean;
  readonly body: string;
};

const isPhase = Schema.is(ChangePhase);

/** The frontmatter's fields and the common ones read from it, with the reasons for each bad one.
 * Unknown keys are tolerated: a file may carry a `description` for another tool, or the `kind:`
 * an older file had, and still be read here. */
export const readCommon = (
  text: string,
):
  | { readonly fields: Record<string, unknown>; readonly common?: CommonFields; readonly reasons: string[] }
  | undefined => {
  const split = splitFrontmatter(text);
  if (!split || typeof split.fields !== "object" || split.fields === null) return undefined;
  const fields = split.fields as Record<string, unknown>;
  const reasons: string[] = [];

  const rawLabel = fields["label"];
  const label = typeof rawLabel === "string" ? rawLabel.trim() : "";
  if (!label) reasons.push("label: required, a string");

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

  const rawEnabled = fields["enabled"];
  const enabled = rawEnabled === undefined ? true : typeof rawEnabled === "boolean" ? rawEnabled : undefined;
  if (enabled === undefined) reasons.push("enabled: a boolean");

  return {
    fields,
    reasons,
    ...(label && enabled !== undefined && (rawPhases === undefined || phases !== undefined)
      ? { common: { label, ...(phases === undefined ? {} : { phases }), enabled, body: split.body } }
      : {}),
  };
};

/** A boolean field: its default when absent, `undefined` when it is not a boolean. */
export const booleanField = (value: unknown, absent: boolean): boolean | undefined =>
  value === undefined ? absent : typeof value === "boolean" ? value : undefined;
