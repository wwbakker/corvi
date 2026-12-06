/**
 * The one opencode plugin Corvi installs: the reporter (`agent-state.ts`), the conversational
 * relay (`turns.ts`) and the inbox loop (`inbox.ts`) composed into the one entry the install points at (`index.ts`). Corvi's tools
 * reach opencode as an MCP server each pane's `OPENCODE_CONFIG_CONTENT` names, not from here.
 *
 * The halves subscribe to opencode's hooks, so composition calls each in turn rather than
 * replacing one with another.
 */
import type { Hooks, PluginInput, PluginModule } from "@opencode-ai/plugin";

import agentState from "./agent-state.ts";
import inbox from "./inbox.ts";
import turns from "./turns.ts";

const server = async (input: PluginInput): Promise<Hooks> => {
  const state = await agentState.server?.(input);
  const relay = await turns.server?.(input);
  const answers = await inbox.server?.(input);
  return {
    event: async (args): Promise<void> => {
      await state?.event?.(args);
      await relay?.event?.(args);
      await answers?.event?.(args);
    },
    dispose: async (): Promise<void> => {
      await answers?.dispose?.();
      await relay?.dispose?.();
      await state?.dispose?.();
    },
  };
};

const combined: PluginModule = { id: "corvi", server };

export default combined;
