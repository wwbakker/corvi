/**
 * The fallback for a pi that predates MCP (no `registerMcpServer`, so no Corvi tools): the one
 * paragraph pointing the agent at the `corvi` CLI instead — behind the pane gate (the pane's
 * role, `./pane-role.ts`, which the server sets in every pane), so a pi outside Corvi sees nothing
 * of this. The details live in the CLI's own group help (`corvi change`, `corvi script`, `corvi prompt`,
 * `corvi subagent` each print theirs); this is only the pointer, deliberately a sentence or two,
 * because every run's prompt pays for it.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import { paneRoleOf, type PaneRole } from "./pane-role.ts";

/** The guide text. */
export const guideText = (changeId: string, projectDirectory?: string): string =>
  `This pane belongs to Corvi change ${changeId} (\`--change\` defaults to it). The \`corvi\` CLI is the change's control plane: \`corvi change\`, \`corvi script\`, \`corvi prompt\` and \`corvi subagent\` each print their own usage.${projectDirectory ? ` The change belongs to a Corvi project, whose folder is ${projectDirectory}: read PROJECT.md there for the background, and keep there what must be remembered after the change.` : ""}`;

/** The guide text in the pane of a project's agent, which belongs to a workspace and no change. */
export const projectGuideText = (workspace: string, project: string): string =>
  `This pane belongs to the Corvi project ${project} of the workspace ${workspace}, and to no change. Its folder is the working directory: read PROJECT.md there first. What you write there is kept, and Corvi commits it. The \`corvi\` CLI is the control plane: \`corvi project\`, \`corvi change\`, \`corvi feedback\` and \`corvi orchestrator\` (its queue of marked feedback) each print their own usage.`;

/** The system-prompt section the guide rides in. */
export const GUIDE_SECTION = "corvi_cli";

/** The `before_agent_start` half, pure over its event and an environment: the section is set
 * inside Corvi and deleted outside, so nothing pi renders changes for anyone else. */
export const applyGuide = (
  event: { systemPromptOptions: { sections: Record<string, string | undefined> } },
  env: Record<string, string | undefined>,
): void => {
  const pane = paneRoleOf(env);
  if (pane === undefined) delete event.systemPromptOptions.sections[GUIDE_SECTION];
  else event.systemPromptOptions.sections[GUIDE_SECTION] = guideOf(pane, env);
};

const guideOf = (pane: PaneRole, env: Record<string, string | undefined>): string => {
  switch (pane.role) {
    case "project":
      return projectGuideText(pane.workspace, pane.project);
    case "change":
      // `CHANGE_PROJECT_ENV` in `@corvi/contracts/projects`, which pi cannot import.
      return guideText(pane.changeId, env["CORVI_CHANGE_PROJECT_DIR"]);
    default:
      return pane satisfies never;
  }
};

export default function cliGuide(pi: ExtensionAPI): void {
  pi.on("before_agent_start", (event) => {
    applyGuide(event, process.env);
  });
}
