/** The agents of a project that its schedules give work to: opened, told, looked at and closed. Given to the
 * runs rather than reached for, so a test runs a schedule without a terminal host. */
import { Effect } from "effect";

import { InternalError, type CorviError } from "@corvi/contracts/errors";
import type { ProjectDto } from "@corvi/contracts/projects";

import { messageOf } from "../../capabilities/effect/support.ts";
import { runtimeAgentExtensions } from "../../capabilities/runtime.ts";
import { openHarnessWindowIn, projectScope } from "../../harnesses/server/env.ts";
import { orchestratorStatus } from "../../orchestrator/server/status.ts";
import {
  standingAgentFree,
  tellStandingAgentWhenFree,
  type StandingAgentBusy,
} from "../../projects/server/standing-agent.ts";
import { agentPaneState, closePane, type AgentPaneState } from "../../terminals/server/index.ts";
import { projectOwner } from "../../terminals/server/owner.ts";
import type { Workspace } from "../../workspace/server/index.ts";

export type ProjectAgents = {
  /** Open an agent on `prompt` in the project's folder, behind what is on screen. Answers its window. */
  readonly start: (
    workspace: Workspace,
    project: ProjectDto,
    prompt: string,
  ) => Effect.Effect<string, CorviError>;
  /** Give the project's standing agent `prompt` if it is free, starting it when it is not running. Answers
   * its window. */
  readonly tell: (
    workspace: Workspace,
    project: ProjectDto,
    prompt: string,
  ) => Effect.Effect<string, CorviError | StandingAgentBusy>;
  /** Whether the standing agent can take a text now. */
  readonly standingFree: (project: ProjectDto) => Effect.Effect<boolean, CorviError>;
  /** Where the agent that was started in `window` stands. */
  readonly stateOf: (window: string) => Effect.Effect<AgentPaneState, CorviError>;
  /** End that agent. A terminal the user opened beside it stays. */
  readonly close: (project: ProjectDto, window: string) => Effect.Effect<void, CorviError>;
  /** Whether the workspace has fewer changes working than it may (`orchestratorMaxActive`). */
  readonly slotFree: (workspace: Workspace, project: ProjectDto) => Effect.Effect<boolean, CorviError>;
};

const internal = ({ message }: { readonly message: string }): InternalError => new InternalError({ message });

export const projectAgents: ProjectAgents = {
  start: (workspace, project, prompt) =>
    Effect.gen(function* () {
      const scope = projectScope(workspace, project.id, project.path);
      const reporterDirs = runtimeAgentExtensions()?.dirs;
      const { window } = yield* openHarnessWindowIn(
        scope,
        { harnessProfile: scope.userKey(yield* scope.discovery) },
        undefined,
        // It must report: the next run looks at whether it is done.
        { intent: "background", prompt, ...(reporterDirs === undefined ? {} : { reporterDirs }) },
      );
      return window;
    }),
  tell: (workspace, project, text) => tellStandingAgentWhenFree({ workspace, project, text }),
  standingFree: (project) => standingAgentFree(project.workspace, project.id),
  // A window's first pane, which the agent was started in, has the window's own id.
  stateOf: (window) =>
    Effect.tryPromise({
      try: () => agentPaneState(window),
      catch: (cause) => internal({ message: messageOf(cause) }),
    }),
  close: (project, window) =>
    Effect.mapError(closePane(projectOwner(project.workspace, project.id), window, window), internal),
  slotFree: (workspace, project) =>
    Effect.map(orchestratorStatus(workspace, project.id), ({ active, maxActive }) => active < maxActive),
};
