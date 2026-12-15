/** Corvi's MCP server as every harness registers it: its name, which prefixes its tools, and the
 * variables `corvi mcp` reads from a pane. */

/** The MCP server's name in a harness's config, and so the prefix of its tools. */
export const CORVI_MCP_SERVER = "corvi";

/** The variables `corvi mcp` reads, from a pane's environment. One filter for every harness that
 * registers the server (`@corvi/contracts/mcp-environment`; pi carries a pinned copy). */
export { mcpEnvironment as corviMcpEnvironment } from "@corvi/contracts/mcp-environment";
