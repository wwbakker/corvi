/** Corvi's MCP server for opencode, and how a pane gets it.
 *
 * opencode reads `OPENCODE_CONFIG_CONTENT` as one more config layer on top of its files, so every
 * Corvi pane carries the `corvi` MCP server there: any `opencode` started in a pane — a harness
 * window, an action, one typed into a shell — has Corvi's tools, and nothing is written to
 * opencode's own config. Outside a Corvi pane the variable is not set and opencode is untouched.
 * (Corvi's opencode plugin, the reporter, is installed globally and checks the pane itself.) */

import { questionsThroughCorvi } from "@corvi/contracts/questions";

/** The environment variable opencode reads an inline config layer from. */
export const OPENCODE_CONFIG_CONTENT_ENV = "OPENCODE_CONFIG_CONTENT";

/** The MCP server's name in opencode's config, and so the prefix of its tools. */
export const CORVI_MCP_SERVER = "corvi";

/** Milliseconds: past the longest a `subagent await` tool call waits
 * (`SUBAGENT_AWAIT_MAX_WAIT_SECONDS`, 30 minutes). opencode (2.4.3) applies one server `timeout` to
 * starting the server, listing its tools and each call, and a progress notification does not
 * extend a call, so the limit itself has to cover the longest call. */
export const CORVI_MCP_TIMEOUT_MS = 1_860_000;

/** An inline config layer as an object: empty when there is none, undefined when the value is not a
 * JSON object. */
const configLayer = (existing: string | undefined): Record<string, unknown> | undefined => {
  if (existing === undefined || existing.trim() === "") return {};
  try {
    const parsed: unknown = JSON.parse(existing);
    return typeof parsed !== "object" || parsed === null || Array.isArray(parsed)
      ? undefined
      : (parsed as Record<string, unknown>);
  } catch {
    return undefined;
  }
};

/** The variables that make an opencode window start on `model` (`provider/model`, optionally with
 * `#variant`): opencode 2's interactive command has no flag for it. Added to the layer the
 * environment already carried; one that is not a JSON object is the user's and is left alone. */
export const opencodeModelEnvironment = (
  existing: string | undefined,
  model: string,
): Record<string, string> => {
  const base = configLayer(existing);
  return base === undefined ? {} : { [OPENCODE_CONFIG_CONTENT_ENV]: JSON.stringify({ ...base, model }) };
};

/** Whether an opencode with these variables asks the user through Corvi: the pane's questions go
 * there, and it is not a subagent's, whose questions are its replies. */
const asksThroughCorvi = (environment: Readonly<Record<string, string>>): boolean =>
  questionsThroughCorvi(environment) && (environment.CORVI_SUBAGENT_ID ?? "") === "";

/** `permission` with opencode's own question tool denied, which keeps it from the model: the turn
 * would stop at a prompt in a terminal nobody watches. A plain value is opencode's short form for
 * every tool. */
const withoutQuestions = (permission: unknown): Record<string, unknown> => ({
  ...(typeof permission === "string"
    ? { "*": permission }
    : typeof permission === "object" && permission !== null && !Array.isArray(permission)
      ? permission
      : {}),
  question: "deny",
});

/** The rule that keeps opencode from starting subagents of its own, for every agent it has. Checked
 * against opencode 2.4.5 (`opencode debug agents`). */
const DENY_OWN_SUBAGENTS = { action: "subagent", resource: "*", effect: "deny" };

/** The config layer a pane gets: Corvi's MCP server added to whatever the environment already
 * carried, and opencode's question tool denied when the pane asks through Corvi. `environment` is
 * what the server is started with: opencode may start a local server with less than its own
 * environment, and `corvi mcp` needs the change and the state root. An existing value that is not a
 * JSON object is the user's and is left alone.
 *
 * `ownSubagents: false` also denies opencode's own subagents, after the rules already there (the last
 * one that matches counts). `permissions` that are not a list are the user's and are left alone. */
export const opencodeConfigContent = (
  existing: string | undefined,
  environment: Readonly<Record<string, string>>,
  options: { readonly ownSubagents: boolean } = { ownSubagents: true },
): string | undefined => {
  const base = configLayer(existing);
  if (base === undefined) return existing;
  const mcp =
    typeof base.mcp === "object" && base.mcp !== null && !Array.isArray(base.mcp)
      ? (base.mcp as Record<string, unknown>)
      : {};
  const permissions = base.permissions ?? [];
  return JSON.stringify({
    ...base,
    ...(asksThroughCorvi(environment) ? { permission: withoutQuestions(base.permission) } : {}),
    ...(options.ownSubagents || !Array.isArray(permissions)
      ? {}
      : { permissions: [...(permissions as readonly unknown[]), DENY_OWN_SUBAGENTS] }),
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

/** The variables `corvi mcp` reads, from a pane's environment. One filter for every harness that
 * registers the server (`@corvi/contracts/mcp-environment`; pi carries a pinned copy). */
export { mcpEnvironment as corviMcpEnvironment } from "@corvi/contracts/mcp-environment";
