/** Which harnesses a workspace can offer here: each one's program on the PATH its panes get, and
 * not turned off in Settings › Harnesses (`disabledHarnesses`, a setting a workspace may override).
 * The harness a pane starts when nothing names one is the default harness, or, when that one cannot
 * run here, the first in registry order that can.
 *
 * Asked fresh on every read, with nothing cached: a program installed a moment ago is offered on
 * the next look. A remote workspace's harnesses are its own server's, which answers with its own
 * machine. */
import { Effect } from "effect";

import type { HarnessImplementation, HarnessRegistry } from "@corvi/agents/harnesses";
import { HARNESSES } from "../registry.ts";
import type { HarnessCatalogEntryDto, HarnessCatalogResponseDto } from "@corvi/contracts/harness-profiles";
import { BadRequestError } from "@corvi/contracts/errors";
import { childEnv } from "../../capabilities/env.ts";
import { commandPath } from "../../capabilities/os.ts";
import { settingsOf, type Workspace } from "../../workspace/server/index.ts";

/** One harness's availability here. */
export type HarnessAvailability = {
  readonly installed: boolean;
  readonly programPath?: string;
  readonly enabled: boolean;
  /** Why it is not offered: turned off, or not installed. */
  readonly unavailable?: string;
};

/** What a machine's availability is read from: the harnesses there are, the PATH a pane gets and
 * the harnesses turned off. The harnesses are an input like the others, so a test can add one. */
export type AvailabilityInputs = {
  readonly harnesses: HarnessRegistry;
  readonly path: string | undefined;
  readonly disabled: readonly string[];
};

/** The inputs as this server has them now, for one workspace (the global settings without one). */
export const currentAvailabilityInputs = (workspace?: Workspace): AvailabilityInputs => ({
  harnesses: HARNESSES,
  // The PATH a pane's program is looked up on (`paneEnv` scrubs the server's the same way). Corvi's
  // own bin directory, which `paneEnv` adds in front, holds no harness program.
  path: childEnv(process.env).PATH,
  disabled: settingsOf(workspace).disabledHarnesses,
});

/** Whether `harness` can be offered with `inputs`, and why not when it cannot. Turned off wins: it
 * is the user's word, and it holds whether the program is installed or not. */
export const availabilityOf = (
  harness: HarnessImplementation,
  inputs: AvailabilityInputs,
): HarnessAvailability => {
  // An unset PATH finds nothing: never this process's own PATH in its place.
  const programPath = commandPath(harness.program, inputs.path ?? "");
  const enabled = !inputs.disabled.includes(harness.id);
  const unavailable = !enabled
    ? `${harness.label} is turned off in Settings › Harnesses`
    : programPath === undefined
      ? `${harness.label} is not installed here: \`${harness.program}\` is not on the PATH Corvi's panes get`
      : undefined;
  return {
    installed: programPath !== undefined,
    ...(programPath === undefined ? {} : { programPath }),
    enabled,
    ...(unavailable === undefined ? {} : { unavailable }),
  };
};

/** Why the harness `id` cannot be offered here, or undefined when it can (or when no harness has
 * that id, which discovery reports on its own). */
export const unavailableReason = (id: string, inputs: AvailabilityInputs): string | undefined => {
  const harness = inputs.harnesses.get(id);
  return harness === undefined ? undefined : availabilityOf(harness, inputs).unavailable;
};

/** A refusal for a start on a harness turned off here. A program that is not installed is not
 * offered, but a start of it is not refused here: its pane says the program is missing, as it
 * always has, and a subagent's start checks its program itself (`harnessProgramProblem`). */
export const refuseDisabled = (
  id: string,
  inputs: AvailabilityInputs,
): Effect.Effect<void, BadRequestError> => {
  const harness = inputs.harnesses.get(id);
  return harness !== undefined && inputs.disabled.includes(id)
    ? Effect.fail(new BadRequestError({ message: `${harness.label} is turned off in Settings › Harnesses` }))
    : Effect.void;
};

/** The harness a pane starts when nothing names one: the default harness, unless it cannot run
 * here, then the first in registry order that can, with a note saying why. When none can, the
 * default harness still: its pane, or the refusal of it, says what is missing. */
export const defaultHarness = (
  inputs: AvailabilityInputs,
): { readonly harness: HarnessImplementation; readonly note?: string } => {
  const preferred = inputs.harnesses.default;
  const reason = availabilityOf(preferred, inputs).unavailable;
  if (reason === undefined) return { harness: preferred };
  const next = inputs.harnesses.all.find(
    (harness) => availabilityOf(harness, inputs).unavailable === undefined,
  );
  return next === undefined
    ? { harness: preferred }
    : { harness: next, note: `${reason}, so ${next.label} is the default` };
};

/** Every harness this server has, with whether it can be offered here and which one is the
 * default. */
export const harnessCatalog = (inputs: AvailabilityInputs): HarnessCatalogResponseDto => {
  const fallback = defaultHarness(inputs);
  return {
    harnesses: inputs.harnesses.all.map((harness): HarnessCatalogEntryDto => {
      const availability = availabilityOf(harness, inputs);
      return {
        id: harness.id,
        label: harness.label,
        program: harness.program,
        builtinProfile: `builtin:${harness.id}`,
        default: harness.id === fallback.harness.id,
        efforts: harness.profile.efforts,
        resumes: harness.resume === "by-id",
        skills:
          harness.skills === undefined ? "none" : harness.skills.canHideOwn ? "corvi" : "corvi-keeps-own",
        installed: availability.installed,
        ...(availability.programPath === undefined ? {} : { programPath: availability.programPath }),
        enabled: availability.enabled,
        ...(availability.unavailable === undefined ? {} : { unavailable: availability.unavailable }),
      };
    }),
    ...(fallback.note === undefined ? {} : { defaultNote: fallback.note }),
  };
};

/** A summary marked with why its harness cannot run here, when it cannot. */
export const withAvailability = <T extends { readonly harness?: string }>(
  summary: T,
  inputs: AvailabilityInputs,
): T & { readonly unavailable?: string } => {
  const reason = summary.harness === undefined ? undefined : unavailableReason(summary.harness, inputs);
  return reason === undefined ? summary : { ...summary, unavailable: reason };
};
