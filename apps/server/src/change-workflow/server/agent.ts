/**
 * Starting a change's agent on its workflow: a harness window on the change's user harness, opened
 * on the `workflow` prompt's text, so the agent's first turn is "follow the workflow".
 *
 * Shared by the orchestrator's start (in the background, its agent made to report) and by the
 * user's own create and convert when they ask for an agent (in front, checking nothing: theirs to
 * watch). The workflow must already be attached: without one there is nothing to follow. While the
 * change's new worktrees are being set up, the window waits (`./held-start.ts`).
 */
import { Effect } from "effect";

import { findIn } from "@corvi/scripts-and-prompts/discovery";
import { renderTemplate } from "@corvi/scripts-and-prompts/render";
import type { ExtensionDirs } from "@corvi/agents/node";
import type { Change } from "@corvi/changes/record";
import { BadRequestError } from "@corvi/contracts/errors";

import { promptDiscoveryFor, setUpAgentEnvironment } from "../../scripts-and-prompts/server/run.ts";
import { factsFor } from "../../change/server/index.ts";
import { openHarnessWindow, type OpenHarnessWindow } from "../../harnesses/server/env.ts";
import { harnessProfileDiscoveryFor, selectedHarnessProfileKey } from "../../harnesses/server/index.ts";
import { newWindowRunningAsync } from "../../terminals/server/windows.ts";
import { openOnceSetUp } from "./held-start.ts";
import { hasWorkflow, WORKFLOW_PROMPT_ID } from "./workflow.ts";

/** The prompt the change's agent starts on: the `workflow` prompt's text, as this change would
 * send it (a workspace's or a repository's own file wins, as it does in the change's menu). */
const workflowPrompt = (change: Change): Effect.Effect<string, BadRequestError> =>
  Effect.gen(function* () {
    const match = findIn(yield* promptDiscoveryFor(change), WORKFLOW_PROMPT_ID);
    if (match.kind !== "one") {
      return yield* new BadRequestError({
        message:
          match.kind === "none"
            ? `there is no "${WORKFLOW_PROMPT_ID}" prompt to start the agent on: restore it in Configuration`
            : `"${WORKFLOW_PROMPT_ID}" names several prompts (${match.entries.map((one) => one.key).join(", ")}): keep one`,
      });
    }
    return renderTemplate(match.entry.value.body, factsFor(change), "text");
  });

/** How the agent's window starts. */
export type WorkflowAgentStart = {
  /** `activate` takes the change's active tab (the user asked for it); `background` does not
   * (work started for them). */
  readonly intent: "activate" | "background";
  /** How the window is opened; the terminal host's by default. */
  readonly open?: OpenHarnessWindow;
  /** Where the global extensions are linked, when the agent must report its state to Corvi. */
  readonly reporterDirs?: ExtensionDirs;
  /** Called once the agent's window is open, which is later than the start while setup runs. */
  readonly onOpened?: () => void;
};

/** Start an agent in `change` on its workflow. Refused, with the step that failed, when the change
 * has no workflow, the prompt cannot be read, or the window cannot be opened. A change still being
 * set up has its agent's window held back until that ends; what refuses the start refuses it now. */
export const startWorkflowAgent = (
  change: Change,
  start: WorkflowAgentStart,
): Effect.Effect<void, BadRequestError> =>
  Effect.gen(function* () {
    if (!(yield* hasWorkflow(change))) {
      return yield* new BadRequestError({
        message: "the change has no workflow for an agent to follow: attach one on its Workflow tab",
      });
    }
    const prompt = yield* workflowPrompt(change).pipe(
      Effect.mapError(
        (error) => new BadRequestError({ message: `reading the agent's prompt: ${error.message}` }),
      ),
    );
    const discovery = yield* harnessProfileDiscoveryFor(change);
    // A container the change's agent runs in is set up before its first agent, once: the start
    // below then waits for those scripts as it does for a new change's.
    for (const failure of yield* setUpAgentEnvironment(change)) {
      console.error(`${change.id}: setting up where its agent runs: ${failure.error ?? "failed"}`);
    }
    yield* openHarnessWindow(
      change,
      { harnessProfile: selectedHarnessProfileKey(change, discovery, "user"), directory: "change" },
      openOnceSetUp(change, start.open ?? newWindowRunningAsync, {
        ...(start.onOpened === undefined ? {} : { onOpened: start.onOpened }),
      }),
      {
        intent: start.intent,
        prompt,
        ...(start.reporterDirs === undefined ? {} : { reporterDirs: start.reporterDirs }),
      },
    ).pipe(
      Effect.mapError(
        (error) => new BadRequestError({ message: `opening the agent's window: ${error.message}` }),
      ),
    );
  });

/** Start the agent the user asked for with a change they just made: in front, on its workflow.
 * Answers why it did not start, or undefined when it did; a failure never undoes the change. */
export const startRequestedAgent = (
  change: Change,
  open?: OpenHarnessWindow,
): Effect.Effect<string | undefined> =>
  startWorkflowAgent(change, { intent: "activate", ...(open === undefined ? {} : { open }) }).pipe(
    Effect.match({ onFailure: (error) => error.message, onSuccess: () => undefined }),
  );
