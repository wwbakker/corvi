/** The scripts and the prompts a change may run. */
import { Schema } from "effect";

import { done, inChange, placementParameters, queuedText, runnerOf } from "./shared.ts";
import { operation } from "./types.ts";

export const scriptList = operation({
  name: "script.list",
  cliPath: ["script", "list"],
  audience: { agent: "script" },
  summary: "the scripts this change may run (their keys)",
  scope: "change",
  parameters: Schema.Struct({}),
  run: async (context) => {
    const scripts = await context.client.scripts.list(inChange(context));
    return done(scripts, scripts.map((script) => `${script.key}\t${script.label}`).join("\n"));
  },
});

export const scriptRun = operation({
  name: "script.run",
  cliPath: ["script", "run"],
  audience: { agent: "script" },
  summary:
    "run one script, optionally in a named window; one that starts a window waits when its worker pool is full",
  scope: "change",
  parameters: Schema.Struct({
    key: Schema.NonEmptyString.annotate({ description: "the script's key, as script list prints it" }),
    window: Schema.optionalKey(Schema.String).annotate({
      description: "the window to run it in (default: the script's own)",
    }),
    ...placementParameters,
  }),
  cli: { positionals: ["key"] },
  run: async (context, params) => {
    const result = await context.client.scripts.run(
      inChange(context),
      params.key,
      params.window,
      runnerOf(params),
      true,
    );
    if (result.queued !== undefined) return done(result, `${params.key} ${queuedText(result.queued)}`);
    return done(
      result,
      `ran ${params.key}${result.window ? ` in ${result.window.label ?? result.window.id}` : ""}`,
    );
  },
});

export const promptList = operation({
  name: "prompt.list",
  cliPath: ["prompt", "list"],
  audience: { agent: "prompt" },
  summary: "the prompts this change may send (their keys)",
  scope: "change",
  parameters: Schema.Struct({}),
  run: async (context) => {
    const prompts = await context.client.prompts.list(inChange(context));
    return done(prompts, prompts.map((prompt) => `${prompt.key}\t${prompt.label}`).join("\n"));
  },
});

export const promptRun = operation({
  name: "prompt.run",
  cliPath: ["prompt", "run"],
  audience: { agent: "prompt" },
  summary: "send one prompt, optionally into a named window",
  scope: "change",
  parameters: Schema.Struct({
    key: Schema.NonEmptyString.annotate({ description: "the prompt's key, as prompt list prints it" }),
    window: Schema.optionalKey(Schema.String).annotate({
      description: "the window to send it to (default: the prompt's own)",
    }),
  }),
  cli: { positionals: ["key"] },
  run: async (context, params) => {
    const result = await context.client.prompts.run(inChange(context), params.key, params.window);
    return done(
      result,
      `sent ${params.key}${result.window ? ` to ${result.window.label ?? result.window.id}` : ""}${result.submitted ? "" : " (not submitted)"}`,
    );
  },
});

export const SCRIPT_AND_PROMPT_OPERATIONS = [scriptList, scriptRun, promptList, promptRun] as const;
