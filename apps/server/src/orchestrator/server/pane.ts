/**
 * The orchestrator's own pane: one harness window that belongs to the workspace, not to a change.
 *
 * It is started by hand, with no prompt: the harness opens idle, and the user sends the prompt
 * that tells the agent what it is (`submitOrchestratorPrompt`, the tab's Submit prompt) when they
 * are ready — after checking the harness, its model, or anything else first. From there its
 * tools carry the recipe. It has one window with one pane — no tabs, no splits — and when its harness exits
 * the window goes with it, so "is it running" is "does the workspace have a window".
 */
import { mkdir } from "node:fs/promises";
import { Effect, Semaphore } from "effect";

import { BadRequestError, InternalError } from "@corvi/contracts/errors";
import type { OrchestratorPaneDto } from "@corvi/contracts/orchestrator";

import { messageOf } from "../../capabilities/effect/support.ts";
import { typedTurn } from "@corvi/agents/harness";

import { trustOrchestratorLaunch } from "../../harnesses/server/trust.ts";
import { implementationOf } from "../../harnesses/server/implementation.ts";
import { harnessWindowCommand, orchestratorHarnessProfileLaunch } from "../../harnesses/server/env.ts";
import {
  orchestratorOwner,
  listWindows,
  stopHostTerminals,
  typeIntoSession,
} from "../../terminals/server/index.ts";
import { ownerKey } from "../../terminals/server/owner.ts";
import { orchestratorDirectory } from "../../terminals/server/window-env.ts";
import { newWindowRunningAsync } from "../../terminals/server/windows.ts";
import type { Workspace } from "../../workspace/server/index.ts";

/** One start or stop of an orchestrator at a time. */
const oneStartAtATime = Semaphore.makeUnsafe(1);

/** The URL path the page opens the orchestrator's terminal socket on. The workspace is in the
 * path, not the query: the pane appends its own query (the size and the session). */
export const orchestratorSocketPath = (workspace: string): string =>
  `/api/orchestrator/${encodeURIComponent(workspace)}/terminal/socket`;

/** What the orchestrator's agent starts on. The steps themselves are in its tools' own
 * descriptions, so this only has to say who it is and where to look. */
export const orchestratorPrompt = (workspace: Workspace): string =>
  [
    `You are the feedback orchestrator of the Corvi workspace "${workspace.name}" (${workspace.id}).`,
    "Feedback entries marked for automated pickup wait in a queue. Your job is to turn them into changes and start an agent on each, a few at a time, until the queue is empty.",
    "Use the Corvi MCP `orchestrator` tool (`corvi orchestrator …` in a shell): read its description first, it carries the steps. Start now.",
  ].join("\n\n");

const unreadable = (cause: unknown): InternalError =>
  new InternalError({ message: `could not read the orchestrator's window: ${messageOf(cause)}` });

/** The orchestrator's pane as it is now. */
export const orchestratorPane = (workspace: Workspace): Effect.Effect<OrchestratorPaneDto, InternalError> =>
  Effect.gen(function* () {
    const windows = yield* listWindows(orchestratorOwner(workspace.id)).pipe(
      Effect.mapError((failure) => unreadable(failure.message)),
    );
    const window = windows[0];
    if (window === undefined) return { workspace: workspace.id, running: false };
    const agentStatus = window.working ? "working" : window.attention ? "waiting" : undefined;
    return {
      workspace: workspace.id,
      running: true,
      sessionId: window.activePane,
      socket: orchestratorSocketPath(workspace.id),
      ...(agentStatus === undefined ? {} : { agentStatus }),
      ...(window.harness === undefined ? {} : { harness: window.harness }),
    };
  });

/** Start the orchestrator: its harness profile (`orchestratorHarnessProfileKey`), in the
 * orchestrator's own directory, without a prompt. One that is already running is answered as it
 * is, never started twice. */
export const startOrchestrator = (
  workspace: Workspace,
): Effect.Effect<OrchestratorPaneDto, BadRequestError | InternalError> =>
  oneStartAtATime.withPermits(1)(
    Effect.gen(function* () {
      const existing = yield* orchestratorPane(workspace);
      if (existing.running) return existing;
      const owner = orchestratorOwner(workspace.id);
      const directory = orchestratorDirectory(workspace.id);
      // Resolved, and refused when its harness is turned off, before anything is written.
      const { profile, launch } = yield* orchestratorHarnessProfileLaunch(workspace, ownerKey(owner));
      yield* Effect.tryPromise({
        try: () => mkdir(directory, { recursive: true }),
        catch: (cause) => new InternalError({ message: `could not make ${directory}: ${messageOf(cause)}` }),
      });
      const command = harnessWindowCommand(profile, { directory, warningsLine: launch.warningsLine });
      // As a change's is: else a harness with a trust question opens on it, and Submit prompt
      // pastes into that question and its Enter picks the default, which exits.
      yield* trustOrchestratorLaunch(implementationOf(profile.harness), directory, launch.env);
      yield* Effect.tryPromise({
        try: () =>
          newWindowRunningAsync(owner, directory, command, {
            cwd: directory,
            envDir: directory,
            env: launch.env,
            harness: launch.key,
            agent: profile.harness,
            intent: "activate",
            keepOpen: false,
          }),
        catch: (cause) => new BadRequestError({ message: messageOf(cause) }),
      });
      return yield* orchestratorPane(workspace);
    }),
  );

/** Stop the orchestrator: end its harness and forget its window. The changes it started are
 * untouched — their agents are their own sessions. */
export const stopOrchestrator = (workspace: Workspace): Effect.Effect<OrchestratorPaneDto, InternalError> =>
  // Under the start's permit: a stop that arrives while a start is opening the window waits for
  // it, and then stops what was started.
  oneStartAtATime.withPermits(1)(stopNow(workspace));

const stopNow = (workspace: Workspace): Effect.Effect<OrchestratorPaneDto, InternalError> =>
  Effect.gen(function* () {
    yield* Effect.tryPromise({
      try: () => stopHostTerminals(orchestratorOwner(workspace.id)),
      catch: (cause) =>
        new InternalError({ message: `could not stop the orchestrator: ${messageOf(cause)}` }),
    });
    return yield* orchestratorPane(workspace);
  });

/** Send the orchestrator its prompt: typed into its running pane and submitted, as a turn is
 * typed into a subagent's (the line cleared, a bracketed paste, then Enter). The user's to press,
 * once the harness is ready; it may be pressed again, after a `/clear` for instance. */
export const submitOrchestratorPrompt = (
  workspace: Workspace,
): Effect.Effect<OrchestratorPaneDto, BadRequestError | InternalError> =>
  // Under the start's permit: two sends from two open pages must not interleave their paste and
  // Enter, and a send must not type into a window a stop is ending.
  oneStartAtATime.withPermits(1)(promptNow(workspace));

const promptNow = (
  workspace: Workspace,
): Effect.Effect<OrchestratorPaneDto, BadRequestError | InternalError> =>
  Effect.gen(function* () {
    const pane = yield* orchestratorPane(workspace);
    if (!pane.running || pane.sessionId === undefined) {
      return yield* new BadRequestError({ message: "the orchestrator is not running: start it first" });
    }
    yield* typeIntoSession(pane.sessionId, typedTurn(orchestratorPrompt(workspace))).pipe(
      Effect.mapError(
        (failure) =>
          new InternalError({ message: `could not send the orchestrator its prompt: ${failure.message}` }),
      ),
    );
    return pane;
  });
