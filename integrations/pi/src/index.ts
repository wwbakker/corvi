/**
 * The one pi extension Corvi installs: the reporter (`agent-state.ts`), the conversational relay
 * (`turns.ts`) and Corvi's MCP server (`mcp.ts`) composed into the one entry an install directory
 * needs (`index.ts`); on a pi without MCP support, the CLI guide (`cli-guide.ts`) instead.
 *
 * `bun run extension:install:pi` links this directory's `*.ts` files into
 * `~/.pi/agent/extensions/corvi/` and removes the older installs' top-level symlinks.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import agentState from "./agent-state.ts";
import cliGuide from "./cli-guide.ts";
import { registerMcp } from "./mcp.ts";
import turns from "./turns.ts";

export default function (pi: ExtensionAPI): void {
  agentState(pi);
  // A pi that predates MCP gets the CLI guide instead of the tools.
  if (!registerMcp(pi, process.env)) cliGuide(pi);
  turns(pi);
}
