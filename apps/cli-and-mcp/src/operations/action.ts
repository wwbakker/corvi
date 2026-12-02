/** The actions a change may run. */
import { Schema } from "effect";

import { done, inChange } from "./shared.ts";
import { operation } from "./types.ts";

export const actionList = operation({
  name: "action.list",
  cliPath: ["action", "list"],
  audience: { agent: "action" },
  summary: "the actions this change may run (their keys)",
  scope: "change",
  parameters: Schema.Struct({}),
  run: async (context) => {
    const actions = await context.client.actions.list(inChange(context));
    return done(actions, actions.map((action) => `${action.key}\t${action.label}`).join("\n"));
  },
});

export const actionRun = operation({
  name: "action.run",
  cliPath: ["action", "run"],
  audience: { agent: "action" },
  summary: "run one action, optionally in a named window",
  scope: "change",
  parameters: Schema.Struct({
    key: Schema.NonEmptyString.annotate({ description: "the action's key, as action list prints it" }),
    window: Schema.optionalKey(Schema.String).annotate({
      description: "the window to run it in (default: the action's own)",
    }),
  }),
  cli: { positionals: ["key"] },
  run: async (context, params) => {
    const result = await context.client.actions.run(inChange(context), params.key, params.window);
    return done(
      result,
      `ran ${params.key}${result.window ? ` in ${result.window}` : ""}${result.submitted ? "" : " (not submitted)"}`,
    );
  },
});

export const ACTION_OPERATIONS = [actionList, actionRun] as const;
