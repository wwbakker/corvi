/** Corvi's MCP server for opencode, and how a pane gets it.
 *
 * opencode reads `OPENCODE_CONFIG_CONTENT` as one more config layer on top of its files, so every
 * Corvi pane carries the `corvi` MCP server there: any `opencode` started in a pane — a harness
 * window, an action, one typed into a shell — has Corvi's tools, and nothing is written to
 * opencode's own config. Outside a Corvi pane the variable is not set and opencode is untouched.
 * (Corvi's opencode plugin, the reporter, is installed globally and checks the pane itself.) */

/** The environment variable opencode reads an inline config layer from. */
export const OPENCODE_CONFIG_CONTENT_ENV = "OPENCODE_CONFIG_CONTENT";

/** The MCP server's name in opencode's config, and so the prefix of its tools. */
export const CORVI_MCP_SERVER = "corvi";

/** Milliseconds: past the longest a `subagent await` tool call waits
 * (`SUBAGENT_AWAIT_MAX_WAIT_SECONDS`, 30 minutes). opencode (2.4.3) applies one server `timeout` to
 * starting the server, listing its tools and each call, and a progress notification does not
 * extend a call, so the limit itself has to cover the longest call. */
export const CORVI_MCP_TIMEOUT_MS = 1_860_000;

/** The config layer a pane gets: Corvi's MCP server added to whatever the environment already
 * carried. `environment` is what the server is started with: opencode may start a local server
 * with less than its own environment, and `corvi mcp` needs the change and the state root. An
 * existing value that is not a JSON object is the user's and is left alone. */
export const opencodeConfigContent = (
  existing: string | undefined,
  environment: Readonly<Record<string, string>>,
): string | undefined => {
  let base: Record<string, unknown> = {};
  if (existing !== undefined && existing.trim() !== "") {
    try {
      const parsed: unknown = JSON.parse(existing);
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return existing;
      base = parsed as Record<string, unknown>;
    } catch {
      return existing;
    }
  }
  const mcp =
    typeof base.mcp === "object" && base.mcp !== null && !Array.isArray(base.mcp)
      ? (base.mcp as Record<string, unknown>)
      : {};
  return JSON.stringify({
    ...base,
    mcp: {
      ...mcp,
      [CORVI_MCP_SERVER]: {
        type: "local",
        command: ["corvi", "mcp"],
        environment: { ...environment },
        enabled: true,
        timeout: CORVI_MCP_TIMEOUT_MS,
        // Offered to the model directly, as tools, rather than inside opencode's code mode: four
        // small tools used often, and the same in every harness.
        codemode: false,
      },
    },
  });
};

/** The variables `corvi mcp` reads, from a pane's environment: Corvi's own, and the state root
 * its server discovery looks in. Only those that are set: an empty `XDG_STATE_HOME` would point
 * discovery at a relative directory. */
export const corviMcpEnvironment = (
  paneEnv: Readonly<Record<string, string | undefined>>,
): Readonly<Record<string, string>> =>
  Object.fromEntries(
    Object.entries(paneEnv).filter(
      (entry): entry is [string, string] =>
        (entry[0].startsWith("CORVI_") || entry[0] === "XDG_STATE_HOME") &&
        entry[1] !== undefined &&
        entry[1] !== "",
    ),
  );
