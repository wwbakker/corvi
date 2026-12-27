/** The feedback orchestrator's own operations: the queue of entries marked for automated pickup,
 * the changes it started, starting one more, and waiting for something to change.
 *
 * They act on a project's orchestrator, not on a change: its pane and the project's own name the project,
 * and a person in a shell names one with `--project` (and `--workspace`, else the default workspace). */
import { Schema } from "effect";

import type { OrchestratorOf } from "@corvi/client";
import type { FeedbackEntryDto } from "@corvi/contracts/feedback";
import type { OrchestratorStatusDto } from "@corvi/contracts/orchestrator";

import { duration } from "@corvi/contracts/display";

import { CliFailure, EXIT } from "../errors.ts";
import { projectList } from "./project.ts";
import { done, ownProjectIn, ownWorkspace, untilAnswered } from "./shared.ts";
import { LinesParameter, screenText } from "./terminal.ts";
import { operation, type OperationContext, type Surface } from "./types.ts";

/** Whose orchestrator: every operation here takes both. */
const OfParameters = {
  project: Schema.optionalKey(Schema.String).annotate({
    description: "the project whose orchestrator it is, by its id (default: the pane's own project)",
  }),
  workspace: Schema.optionalKey(Schema.String).annotate({
    description: "the project's workspace, by its id (default: the pane's own, else the default workspace)",
  }),
};

/** The orchestrator an operation is about: that of the project named, else of the pane's own. */
const orchestratorOf = (
  { role, surface }: Pick<OperationContext, "role" | "surface">,
  params: { readonly project?: string; readonly workspace?: string },
): OrchestratorOf => {
  const workspace = params.workspace || ownWorkspace(role);
  const project = params.project || ownProjectIn(role, workspace);
  if (project === undefined)
    throw new CliFailure(
      `each project has its own orchestrator: name the project (${surface.command(projectList)} prints them)`,
      EXIT.usage,
    );
  return { project, ...(workspace === undefined ? {} : { workspace }) };
};

const queueLine = (entry: FeedbackEntryDto): string => {
  const repositories = entry.metadata.repositories.map((spec) => spec.path).join(",");
  const tags = entry.tags.length ? ` [${entry.tags.join(", ")}]` : "";
  return `${entry.id}\t${entry.kind}\tworkflow=${entry.pickup?.workflow ?? ""}\trepositories=${repositories}\t${entry.description}${tags}`;
};

const slotsLine = (status: OrchestratorStatusDto): string => {
  const open = status.maxOpen === undefined ? "" : `, ${status.open} of ${status.maxOpen} open`;
  return `${status.active} of ${status.maxActive} working${open}, ${status.freeSlots} free; ${status.queue.length} queued (revision ${status.revision})`;
};

const statusText = (status: OrchestratorStatusDto): string =>
  [
    slotsLine(status),
    ...status.changes.map((change) => {
      const state =
        change.coolingUntil === undefined
          ? change.state
          : `${change.state} (cooling down until ${change.coolingUntil})`;
      return `${change.changeId}\t${state}\t${change.title}`;
    }),
    ...status.others.map((change) => {
      const state =
        change.coolingUntil === undefined ? "working" : `working (cooling down until ${change.coolingUntil})`;
      return `${change.changeId}\t${state}, not started by this orchestrator\t${change.title}`;
    }),
  ].join("\n");

export const orchestratorQueue = operation({
  name: "orchestrator.queue",
  cliPath: ["orchestrator", "queue"],
  audience: { agent: "orchestrator", orchestrator: true },
  summary: "the entries marked for automated pickup that are still waiting, oldest first",
  scope: "global",
  parameters: Schema.Struct(OfParameters),
  run: async (context, params) => {
    const status = await context.client.orchestrator.status(orchestratorOf(context, params));
    return done(
      { queue: status.queue, freeSlots: status.freeSlots, revision: status.revision },
      status.queue.length === 0 ? "the queue is empty" : status.queue.map(queueLine).join("\n"),
    );
  },
});

export const orchestratorStatus = operation({
  name: "orchestrator.status",
  cliPath: ["orchestrator", "status"],
  audience: { agent: "orchestrator", orchestrator: true },
  summary: "the changes the orchestrator started (working or waiting), the cap and the free slots",
  scope: "global",
  parameters: Schema.Struct(OfParameters),
  run: async (context, params) => {
    const status = await context.client.orchestrator.status(orchestratorOf(context, params));
    return done(status, statusText(status));
  },
});

export const orchestratorStart = operation({
  name: "orchestrator.start",
  cliPath: ["orchestrator", "start"],
  audience: { agent: "orchestrator", orchestrator: true },
  summary:
    "turn one queued entry into a change with its workflow and start an agent on it; refused when no slot is free",
  scope: "global",
  parameters: Schema.Struct({
    entry: Schema.NonEmptyString.annotate({ description: "the feedback entry's id, as queue prints it" }),
    ...OfParameters,
  }),
  cli: { positionals: ["entry"] },
  run: async (context, params) => {
    const result = await context.client.orchestrator.start(params.entry, orchestratorOf(context, params));
    return result.started
      ? done(result, `started ${result.changeId} from ${result.entryId}`)
      : done(
          result,
          `made ${result.changeId} from ${result.entryId}, but its agent was not started: ${result.problem ?? "unknown"} — it holds no slot and is the user's to start`,
          EXIT.failure,
        );
  },
});

/** How long `orchestrator await` asks again while it reaches no server: the server's own park. */
const ORCHESTRATOR_AWAIT_RETRY_MS = 300_000;

/** The retry window: the server's own park, which `CORVI_ORCHESTRATOR_AWAIT_MS` shortens for a
 * test on both sides. */
const retryWindowMs = (env: Readonly<Record<string, string | undefined>>): number =>
  Number(env.CORVI_ORCHESTRATOR_AWAIT_MS) || ORCHESTRATOR_AWAIT_RETRY_MS;

/** How `orchestrator await` ends when the server stayed out of reach: not a refusal, and the call
 * that waits again, as the caller's surface spells it. */
const orchestratorUnreachable = (
  surface: Surface,
  params: { readonly since?: string; readonly project?: string; readonly workspace?: string },
  unreachableMs: number,
): CliFailure =>
  new CliFailure(
    `the server could not be reached for ${duration(Math.max(1, Math.round(unreachableMs / 1000)))}, ` +
      "so Corvi could not tell how the workspace stands. " +
      `Call ${surface.invocation(orchestratorAwait, params)} again once the server answers.`,
    EXIT.noServer,
  );

export const orchestratorAwait = operation({
  name: "orchestrator.await",
  cliPath: ["orchestrator", "await"],
  audience: { agent: "orchestrator", orchestrator: true },
  summary:
    "block until the status changes (a slot frees, a change settles, the queue changes); answers timeout after five minutes",
  scope: "global",
  parameters: Schema.Struct({
    since: Schema.optionalKey(Schema.String).annotate({
      description:
        "the revision of the status you last read: answers at once when it is already different (default: wait for a change from now)",
    }),
    ...OfParameters,
  }),
  run: async (context, params) => {
    // One request the server parks for up to five minutes. While it reaches no server, it is
    // asked again for as long as that park would have lasted: the await only reads.
    const of = orchestratorOf(context, params);
    const result = await untilAnswered(
      context,
      performance.now() + retryWindowMs(context.env),
      () => context.client.orchestrator.await(params.since, of),
      (unreachableMs) => orchestratorUnreachable(context.surface, params, unreachableMs),
    );
    return done(
      result,
      `${result.outcome}\n${statusText(result.status)}`,
      result.outcome === "timeout" ? EXIT.timeout : EXIT.ok,
    );
  },
});

/** For whoever checks on the orchestrator from outside: its own pane is not offered this as a
 * tool. */
export const orchestratorScreen = operation({
  name: "orchestrator.screen",
  cliPath: ["orchestrator", "screen"],
  audience: { agent: "orchestrator", orchestrator: false },
  summary: "what the orchestrator's own pane shows now, as text",
  scope: "global",
  parameters: Schema.Struct({ lines: LinesParameter, ...OfParameters }),
  run: async (context, params) => {
    const value = await context.client.orchestrator.screen(params.lines, orchestratorOf(context, params));
    return done(value, screenText(value));
  },
});

export const ORCHESTRATOR_OPERATIONS = [
  orchestratorQueue,
  orchestratorStatus,
  orchestratorStart,
  orchestratorAwait,
  orchestratorScreen,
] as const;
