/**
 * Whether to start an agent on the workflow when you make a change: the wizard's create and the
 * Feedback page's convert each remember your last choice, per workspace. Off until first chosen.
 */
import { getPref, setPref } from "./prefs.ts";

/** Where the choice is made. */
export type StartAgentSurface = "create" | "convert";

const startAgentPref = (surface: StartAgentSurface, workspace: string | undefined): string =>
  `corvi:start-agent:${surface}:${encodeURIComponent(workspace ?? "")}`;

/** The choice last made on `surface` in this workspace; false when none was. */
export const rememberedStartAgent = (surface: StartAgentSurface, workspace: string | undefined): boolean =>
  getPref(startAgentPref(surface, workspace)) === "1";

export const rememberStartAgent = (
  surface: StartAgentSurface,
  workspace: string | undefined,
  start: boolean,
): void => setPref(startAgentPref(surface, workspace), start ? "1" : "0");
