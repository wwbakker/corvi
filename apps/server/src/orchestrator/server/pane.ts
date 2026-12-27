/** Who picks up a project's feedback: its standing agent (`projects/server/standing-agent.ts`), once the
 * user asks it to. What it is asked is short, since its tools carry the steps. */
import { Effect } from "effect";

import { NotFoundError, type CorviError, type InternalError } from "@corvi/contracts/errors";
import type { OrchestratorPaneDto } from "@corvi/contracts/orchestrator";
import { PROJECT_FILE, type ProjectDto } from "@corvi/contracts/projects";
import type { TerminalScreenDto } from "@corvi/contracts/api";

import { standingAgent, tellStandingAgent } from "../../projects/server/standing-agent.ts";
import { readOpenProject } from "../../projects/server/store.ts";
import { projectOwner } from "../../terminals/server/owner.ts";
import { paneScreen } from "../../terminals/server/pane-screen.ts";
import type { Workspace } from "../../workspace/server/index.ts";

export const orchestratorPrompt = (workspace: Workspace, project: ProjectDto): string =>
  [
    `You are an agent of the Corvi project "${project.title}" (${project.id}), in the workspace "${workspace.name}" (${workspace.id}), and you pick up its feedback.`,
    `Your working directory is the project's folder. Read ${PROJECT_FILE} there first, and what it points to. Your session does not last: what you or a later agent must remember goes in a file there. Corvi commits it by itself.`,
    "Feedback entries about the project's repositories that are marked for automated pickup wait in a queue. Your job is to turn them into changes and start an agent on each, a few at a time, until the queue is empty.",
    "Use the Corvi MCP `orchestrator` tool (`corvi orchestrator …` in a shell): read its description first, it carries the steps. Start now.",
  ].join("\n\n");

/** The project's standing agent as it is now. */
export const orchestratorPane = (
  workspace: Workspace,
  project: string,
): Effect.Effect<OrchestratorPaneDto, InternalError> =>
  Effect.map(standingAgent(workspace.id, project), (agent) => ({
    workspace: workspace.id,
    project,
    running: agent !== undefined,
    ...(agent === undefined ? {} : { window: agent.window }),
    ...(agent?.status === undefined ? {} : { agentStatus: agent.status }),
    ...(agent?.harness === undefined ? {} : { harness: agent.harness }),
  }));

/** Ask the project's standing agent to pick up feedback, starting it when it is not running. */
export const startOrchestrator = (
  workspace: Workspace,
  project: string,
): Effect.Effect<OrchestratorPaneDto, CorviError> =>
  Effect.gen(function* () {
    const read = yield* readOpenProject(workspace.id, project);
    yield* tellStandingAgent({
      workspace,
      project: read,
      text: orchestratorPrompt(workspace, read),
    });
    return yield* orchestratorPane(workspace, project);
  });

/** What it shows now, with `lines` rows from above the screen. */
export const orchestratorScreen = (
  workspace: Workspace,
  project: string,
  lines: number,
): Effect.Effect<TerminalScreenDto, CorviError> =>
  Effect.gen(function* () {
    const agent = yield* standingAgent(workspace.id, project);
    if (agent === undefined)
      return yield* new NotFoundError({ message: `the project ${project} has no standing agent running` });
    return yield* paneScreen(projectOwner(workspace.id, project), { pane: agent.pane }, lines);
  });
