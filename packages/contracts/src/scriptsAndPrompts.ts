/** The wire vocabulary of the scripts and prompts a change runs: what the change's menu lists and
 * what a run carries back.
 *
 * The client names a script or a prompt by key and never sends or receives its text: a prompt is
 * pasted and a script is run where the file said, and the words stay on the machine. */
import { QueuedIn } from "./pools.ts";
import { RunnerTarget } from "./runners.ts";
import { Schema } from "effect";

import { ConfigFileSourceSchema } from "./configFiles.ts";

/** Where a script runs: the pane you are on, or a new window of its own. */
export const ScriptTarget = Schema.Literals(["active", "new"]);
export type ScriptTarget = typeof ScriptTarget.Type;

/** Where a prompt goes: the pane you are on, the window an agent runs in, or a new window. */
export const PromptTarget = Schema.Literals(["active", "agent", "new"]);
export type PromptTarget = typeof PromptTarget.Type;

/** Where a script's or a prompt's file was discovered. */
export const RunnableSource = ConfigFileSourceSchema;
export type RunnableSource = typeof RunnableSource.Type;

const summaryFields = {
  /** Names the file's place, not its text: running one is naming the key, and the server resolves
   * the file again. */
  key: Schema.String,
  label: Schema.String,
  source: RunnableSource,
  /** The workspace or repository the file came from ("orders-api"), for its source line. */
  sourceLabel: Schema.optional(Schema.String),
};

/** One script as the menu lists it. */
export const ScriptSummarySchema = Schema.Struct({ ...summaryFields, target: ScriptTarget });
export type ScriptSummaryDto = typeof ScriptSummarySchema.Type;

/** One prompt as the menu lists it. */
export const PromptSummarySchema = Schema.Struct({ ...summaryFields, target: PromptTarget });
export type PromptSummaryDto = typeof PromptSummarySchema.Type;

/** Run one script or prompt by key. */
export const RunRequestSchema = Schema.Struct({
  key: Schema.String,
  /** The window the menu was opened on (its backing session id): `target: active` means this one. */
  window: Schema.optional(Schema.String),
  /** For a script that starts a window: where that window is asked to run, over the script's own
   * word. */
  runner: Schema.optional(RunnerTarget),
  /** For a script that starts a window: wait for a slot when its pool is full, as work an agent asks
   * for does. Absent, it runs now, as what a person asks for does. */
  queue: Schema.optional(Schema.Boolean),
});
export type RunRequestDto = typeof RunRequestSchema.Type;

/** What a run did, as facts — the page composes its own notice from them. */
export const RunResultSchema = Schema.Struct({
  /** Whether Enter followed: always for a script; for a prompt only when it submits. False leaves
   * a prompt waiting in the agent's editor for you to read. */
  submitted: Schema.Boolean,
  /** A window was started for this run (`target: new`, or `agent` with none running). */
  started: Schema.Boolean,
  /** The window it landed in, freshly started ones included. */
  window: Schema.optional(
    Schema.Struct({
      id: Schema.String,
      label: Schema.optional(Schema.String),
    }),
  ),
  /** It waits for a slot: nothing was submitted or started yet. */
  queued: Schema.optional(QueuedIn),
});
export type RunResultDto = typeof RunResultSchema.Type;
