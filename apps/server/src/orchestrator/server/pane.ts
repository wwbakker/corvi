/**
 * An orchestrator's own pane: one harness window that belongs to a project's orchestrator, beside the
 * project's own terminals. It runs in the project's folder, so what it writes down is the project's.
 *
 * It is started by hand, with no prompt: the harness opens idle, and the user sends the prompt
 * that tells the agent what it is (`submitOrchestratorPrompt`, the tab's Submit prompt) when they
 * are ready — after checking the harness, its model, or anything else first. From there its
 * tools carry the recipe. It has one window with one pane — no tabs, no splits — and when its harness exits
 * the window goes with it, so "is it running" is "does it have a window".
 */
import { Effect, Semaphore } from "effect";

import { BadRequestError, InternalError, type NotFoundError } from "@corvi/contracts/errors";
import type { OrchestratorPaneDto } from "@corvi/contracts/orchestrator";
import { PROJECT_FILE, type ProjectDto } from "@corvi/contracts/projects";

import { messageOf } from "../../capabilities/effect/support.ts";
import { typedTurn } from "@corvi/agents/harness";

import { trustUnder } from "../../harnesses/server/trust.ts";
import { implementationOf } from "../../harnesses/server/implementation.ts";
import { harnessWindowCommand, orchestratorHarnessProfileLaunch } from "../../harnesses/server/env.ts";
import {
  orchestratorOwner,
  listWindows,
  stopHostTerminals,
  typeIntoSession,
} from "../../terminals/server/index.ts";
import { ownerKey } from "../../terminals/server/owner.ts";
import { readOpenProject, readProject } from "../../projects/server/store.ts";
import { newWindowRunningAsync } from "../../terminals/server/windows.ts";
import type { Workspace } from "../../workspace/server/index.ts";

/** One start or stop of an orchestrator at a time. */
const oneStartAtATime = Semaphore.makeUnsafe(1);

/** The URL path the page opens the orchestrator's terminal socket on. Whose it is is in the path, not
 * the query: the pane appends its own query (the size and the session). */
export const orchestratorSocketPath = (workspace: string, project: string): string =>
  `/api/orchestrator/${encodeURIComponent(workspace)}/${encodeURIComponent(project)}/terminal/socket`;

/** What the orchestrator's agent starts on. The steps themselves are in its tools' own
 * descriptions, so this only has to say who it is and where to look. */
export const orchestratorPrompt = (workspace: Workspace, project: ProjectDto): string =>
  [
    `You are the feedback orchestrator of the Corvi project "${project.title}" (${project.id}), in the workspace "${workspace.name}" (${workspace.id}).`,
    `Your working directory is the project's folder. Read ${PROJECT_FILE} there first, and what it points to. Your session does not last: what you or a later orchestrator must remember goes in a file there. Corvi commits it by itself.`,
    "Feedback entries about the project's repositories that are marked for automated pickup wait in a queue. Your job is to turn them into changes and start an agent on each, a few at a time, until the queue is empty.",
    "Use the Corvi MCP `orchestrator` tool (`corvi orchestrator …` in a shell): read its description first, it carries the steps. Start now.",
  ].join("\n\n");

const unreadable = (cause: unknown): InternalError =>
  new InternalError({ message: `could not read the orchestrator's window: ${messageOf(cause)}` });

/** The orchestrator's pane as it is now. */
export const orchestratorPane = (
  workspace: Workspace,
  project: string,
): Effect.Effect<OrchestratorPaneDto, InternalError> =>
  Effect.gen(function* () {
    const windows = yield* listWindows(orchestratorOwner(workspace.id, project)).pipe(
      Effect.mapError((failure) => unreadable(failure.message)),
    );
    const window = windows[0];
    if (window === undefined) return { workspace: workspace.id, project, running: false };
    const agentStatus = window.working ? "working" : window.attention ? "waiting" : undefined;
    return {
      workspace: workspace.id,
      project,
      running: true,
      sessionId: window.activePane,
      socket: orchestratorSocketPath(workspace.id, project),
      ...(agentStatus === undefined ? {} : { agentStatus }),
      ...(window.harness === undefined ? {} : { harness: window.harness }),
    };
  });

/** Start the orchestrator: its harness profile (`orchestratorHarnessProfileKey`), in the project's
 * folder, without a prompt. One that is already running is answered as it
 * is, never started twice. */
export const startOrchestrator = (
  workspace: Workspace,
  project: string,
): Effect.Effect<OrchestratorPaneDto, BadRequestError | NotFoundError | InternalError> =>
  oneStartAtATime.withPermits(1)(
    Effect.gen(function* () {
      const { path: directory } = yield* readOpenProject(workspace.id, project);
      const existing = yield* orchestratorPane(workspace, project);
      if (existing.running) return existing;
      const owner = orchestratorOwner(workspace.id, project);
      // Resolved, and refused when its harness is turned off, before anything is written.
      const { profile, launch } = yield* orchestratorHarnessProfileLaunch(workspace, ownerKey(owner));
      const command = harnessWindowCommand(profile, { directory, warningsLine: launch.warningsLine });
      // As a change's is: else a harness with a trust question opens on it, and Submit prompt
      // pastes into that question and its Enter picks the default, which exits.
      yield* trustUnder(implementationOf(profile.harness), directory, directory, launch.env);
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
      return yield* orchestratorPane(workspace, project);
    }),
  );

/** Stop the orchestrator: end its harness and forget its window. The changes it started are
 * untouched — their agents are their own sessions. */
export const stopOrchestrator = (
  workspace: Workspace,
  project: string,
): Effect.Effect<OrchestratorPaneDto, InternalError> =>
  // Under the start's permit: a stop that arrives while a start is opening the window waits for
  // it, and then stops what was started.
  oneStartAtATime.withPermits(1)(stopNow(workspace, project));

const stopNow = (workspace: Workspace, project: string): Effect.Effect<OrchestratorPaneDto, InternalError> =>
  Effect.gen(function* () {
    yield* Effect.tryPromise({
      try: () => stopHostTerminals(orchestratorOwner(workspace.id, project)),
      catch: (cause) =>
        new InternalError({ message: `could not stop the orchestrator: ${messageOf(cause)}` }),
    });
    return yield* orchestratorPane(workspace, project);
  });

/** Send the orchestrator its prompt: typed into its running pane and submitted, as a turn is
 * typed into a subagent's (the line cleared, a bracketed paste, then Enter). The user's to press,
 * once the harness is ready; it may be pressed again, after a `/clear` for instance. */
export const submitOrchestratorPrompt = (
  workspace: Workspace,
  project: string,
): Effect.Effect<OrchestratorPaneDto, BadRequestError | NotFoundError | InternalError> =>
  // Under the start's permit: two sends from two open pages must not interleave their paste and
  // Enter, and a send must not type into a window a stop is ending.
  oneStartAtATime.withPermits(1)(promptNow(workspace, project));

const promptNow = (
  workspace: Workspace,
  project: string,
): Effect.Effect<OrchestratorPaneDto, BadRequestError | NotFoundError | InternalError> =>
  Effect.gen(function* () {
    const read = yield* readProject(workspace.id, project);
    const pane = yield* orchestratorPane(workspace, project);
    if (!pane.running || pane.sessionId === undefined) {
      return yield* new BadRequestError({ message: "the orchestrator is not running: start it first" });
    }
    yield* typeIntoSession(pane.sessionId, typedTurn(orchestratorPrompt(workspace, read))).pipe(
      Effect.mapError(
        (failure) =>
          new InternalError({ message: `could not send the orchestrator its prompt: ${failure.message}` }),
      ),
    );
    return pane;
  });
