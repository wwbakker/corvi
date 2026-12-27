/**
 * Starting one queued entry: the entry becomes a change, the change gets the entry's workflow,
 * and an agent is started in it on the "Follow the workflow" prompt.
 *
 * One start at a time, whichever project's orchestrator asks. The cap is checked and the agent started under one permit, so two starts
 * arriving together cannot both take the last slot.
 *
 * Not retried and not undone. Converting an entry is the point of no return: from there the
 * change exists, the entry points at it, and a later step that fails is reported in the answer
 * (`started: false`, with the reason) rather than rolled back. Such a change holds no slot, and
 * is the user's to open and start.
 */
import { Effect, Semaphore } from "effect";

import type { Change } from "@corvi/changes/record";
import {
  BadRequestError,
  ConflictError,
  InternalError,
  NotFoundError,
  type CorviError,
} from "@corvi/contracts/errors";
import type { OrchestratorStartResultDto } from "@corvi/contracts/orchestrator";

import { announce } from "../../capabilities/bus.ts";
import { messageOf } from "../../capabilities/effect/support.ts";
import { runtimeAgentExtensions } from "../../capabilities/runtime.ts";
import { readChange } from "../../change/server/index.ts";
import { startWorkflowAgent } from "../../change-workflow/server/agent.ts";
import { attachTemplate } from "../../change-workflow/server/workflow.ts";
import { convertFeedback } from "../../feedback/server/convert.ts";
import { listFeedback } from "../../feedback/server/store.ts";
import { readOpenProject } from "../../projects/server/store.ts";
import type { OpenHarnessWindow } from "../../harnesses/server/env.ts";
import type { Workspace } from "../../workspace/server/index.ts";
import { startRefusal } from "./model.ts";
import { rememberStart } from "./started.ts";
import { statusOfEntries } from "./status.ts";

const oneStartAtATime = Semaphore.makeUnsafe(1);

/** A step of the start, its failure saying which step it was. */
const during = <A>(step: string, effect: Effect.Effect<A, CorviError>): Effect.Effect<A, BadRequestError> =>
  Effect.mapError(effect, (error) => new BadRequestError({ message: `${step}: ${error.message}` }));

/** Give the new change its workflow and start its agent. */
const startAgent = (
  change: Change,
  workflow: string,
  open: OpenHarnessWindow | undefined,
): Effect.Effect<void, CorviError> =>
  Effect.gen(function* () {
    yield* during("attaching the workflow", attachTemplate(change, workflow, "agent"));
    const reporterDirs = runtimeAgentExtensions()?.dirs;
    // Started for the user, not by them: it must not take the tab they are looking at. Its slot is
    // read from its agent's reports, so a harness that cannot report is refused: read as waiting
    // after the start grace, it would free a slot it is still working in.
    yield* startWorkflowAgent(change, {
      intent: "background",
      ...(open === undefined ? {} : { open }),
      ...(reporterDirs === undefined ? {} : { reporterDirs }),
      // The start grace runs from the window, not from the hold before it.
      onOpened: () => rememberStart(change.id),
    });
  });

/** Start the queued entry `entryId` as a change of the project. Refused when the entry is not startable or no
 * slot is free; see the module comment for what a failure after the convert leaves behind. */
export const startEntry = (
  workspace: Workspace,
  projectId: string,
  entryId: string,
  /** How the agent's window is opened; the terminal host's by default. */
  open?: OpenHarnessWindow,
): Effect.Effect<OrchestratorStartResultDto, CorviError> =>
  oneStartAtATime.withPermits(1)(
    Effect.gen(function* () {
      const project = yield* readOpenProject(workspace.id, projectId);
      const entries = yield* listFeedback(workspace.id);
      const entry = entries.find((one) => one.id === entryId);
      const status = yield* statusOfEntries(workspace, project, entries);
      const refusal = startRefusal(status, project, entry, entryId);
      if (entry === undefined) return yield* new NotFoundError({ message: refusal ?? "" });
      if (refusal !== undefined) return yield* new ConflictError({ message: refusal });
      const workflow = entry.pickup?.workflow ?? "";

      const converted = yield* convertFeedback(workspace.id, entry.id, "orchestrator", project.id);
      const change = yield* readChange(converted.changeId).pipe(
        Effect.mapError((error) => new InternalError({ message: messageOf(error) })),
      );
      if (change === null) {
        return yield* new InternalError({ message: `the change ${converted.changeId} is gone` });
      }

      const started = yield* Effect.result(startAgent(change, workflow, open));
      yield* Effect.sync(() => announce("changes"));
      if (started._tag === "Failure") {
        return {
          changeId: change.id,
          entryId: entry.id,
          started: false,
          problem: started.failure.message,
        };
      }
      return { changeId: change.id, entryId: entry.id, started: true };
    }),
  );
