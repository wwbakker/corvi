/**
 * Starting one queued entry: the entry becomes a change, the change gets the entry's workflow,
 * and an agent is started in it on the "Follow the workflow" prompt.
 *
 * One start at a time. The cap is checked and the agent started under one permit, so two starts
 * arriving together cannot both take the last slot.
 *
 * Not retried and not undone. Converting an entry is the point of no return: from there the
 * change exists, the entry points at it, and a later step that fails is reported in the answer
 * (`started: false`, with the reason) rather than rolled back. Such a change holds no slot, and
 * is the user's to open and start.
 */
import { Effect, Semaphore } from "effect";

import { discoverActions } from "@corvi/actions/node";
import { renderActionBody } from "@corvi/actions/render";
import type { Change } from "@corvi/changes/record";
import {
  BadRequestError,
  ConflictError,
  InternalError,
  NotFoundError,
  type CorviError,
} from "@corvi/contracts/errors";
import type { OrchestratorStartResultDto } from "@corvi/contracts/orchestrator";

import { actionRootsFor } from "../../actions/server/run.ts";
import { announce } from "../../capabilities/bus.ts";
import { messageOf } from "../../capabilities/effect/support.ts";
import { runtimeAgentExtensions } from "../../capabilities/runtime.ts";
import { factsFor, readChange } from "../../change/server/index.ts";
import { attachTemplate } from "../../change-workflow/server/workflow.ts";
import { convertFeedback } from "../../feedback/server/convert.ts";
import { listFeedback } from "../../feedback/server/store.ts";
import { openHarnessWindow, type OpenHarnessWindow } from "../../harnesses/server/env.ts";
import { selectedHarnessProfileKey } from "../../harnesses/server/selection.ts";
import type { Workspace } from "../../workspace/server/index.ts";
import { startRefusal } from "./model.ts";
import { rememberStart } from "./started.ts";
import { statusOfEntries } from "./status.ts";

const oneStartAtATime = Semaphore.makeUnsafe(1);

/** The shipped action whose text tells an agent to follow its change's workflow. */
const WORKFLOW_ACTION_ID = "workflow";

/** The prompt the change's agent starts on: the `workflow` action's text, as this change would
 * run it (a workspace's or a repository's own file wins, as it does in the Actions menu). */
const workflowPrompt = (change: Change): Effect.Effect<string, BadRequestError> =>
  Effect.gen(function* () {
    const discovery = yield* actionRootsFor(change).pipe(Effect.flatMap(discoverActions));
    const found = discovery.actions.find((action) => action.id === WORKFLOW_ACTION_ID);
    if (found === undefined) {
      return yield* new BadRequestError({
        message: `there is no "${WORKFLOW_ACTION_ID}" action to start the agent on: restore it on the Actions page`,
      });
    }
    return renderActionBody(found.action.body, factsFor(change), "text");
  });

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
    const prompt = yield* during("reading the agent's prompt", workflowPrompt(change));
    const reporterDirs = runtimeAgentExtensions()?.dirs;
    yield* during(
      "opening the agent's window",
      openHarnessWindow(
        change,
        { harnessProfile: selectedHarnessProfileKey(change, "user"), directory: "change" },
        open,
        // Started for the user, not by them: it must not take the tab they are looking at. Its
        // slot is read from its agent's reports, so a harness that cannot report is refused:
        // read as waiting after the start grace, it would free a slot it is still working in.
        {
          intent: "background",
          prompt,
          ...(reporterDirs === undefined ? {} : { reporterDirs }),
        },
      ),
    );
  });

/** Start the queued entry `entryId` of `workspace`. Refused when the entry is not startable or no
 * slot is free; see the module comment for what a failure after the convert leaves behind. */
export const startEntry = (
  workspace: Workspace,
  entryId: string,
  /** How the agent's window is opened; the terminal host's by default. */
  open?: OpenHarnessWindow,
): Effect.Effect<OrchestratorStartResultDto, CorviError> =>
  oneStartAtATime.withPermits(1)(
    Effect.gen(function* () {
      const entries = yield* listFeedback(workspace.id);
      const entry = entries.find((one) => one.id === entryId);
      const status = yield* statusOfEntries(workspace, entries);
      const refusal = startRefusal(status, entry, entryId);
      if (entry === undefined) return yield* new NotFoundError({ message: refusal ?? "" });
      if (refusal !== undefined) return yield* new ConflictError({ message: refusal });
      const workflow = entry.pickup?.workflow ?? "";

      const converted = yield* convertFeedback(workspace.id, entry.id, "orchestrator");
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
      yield* Effect.sync(() => rememberStart(change.id));
      return { changeId: change.id, entryId: entry.id, started: true };
    }),
  );
