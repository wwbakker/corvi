/**
 * The variables `corvi mcp` is started with, taken from the environment of the pane it serves:
 * Corvi's own (`CORVI_*`) and the state root its server discovery looks in (`XDG_STATE_HOME`).
 * Only those that are set: an empty `XDG_STATE_HOME` would point discovery at a relative
 * directory. A harness may start an MCP server with less than its own environment, so each one
 * that registers `corvi mcp` passes these on by name.
 *
 * Canonical in `packages/contracts/src/mcpEnvironment.ts`. pi loads its extension outside Corvi's
 * module graph, so `integrations/pi/src/mcp-environment.ts` is a byte-for-byte copy, pinned equal
 * by `tests/integration/app/relayParity.test.ts`: change both in the same commit. No imports, so
 * the copy stands alone.
 */
export const mcpEnvironment = (
  env: Readonly<Record<string, string | undefined>>,
): Readonly<Record<string, string>> =>
  Object.fromEntries(
    Object.entries(env).filter(
      (entry): entry is [string, string] =>
        (entry[0].startsWith("CORVI_") || entry[0] === "XDG_STATE_HOME") &&
        entry[1] !== undefined &&
        entry[1] !== "",
    ),
  );
