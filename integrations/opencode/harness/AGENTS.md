# @corvi/opencode-harness

## Owns

opencode's Corvi side, run in Corvi's server: the `opencode` implementation (a session made with its model, then opened), the config layer (`src/node/config.ts`), how its panes open (`src/launch.ts`), its global plugin link and transcripts read through its own CLI (`src/node/transcripts.ts`). Built-in profile: `opencode`.

## Does not own

The plugin opencode loads (`integrations/opencode/src`). The harness contract, the registry and the default are in
[`@corvi/agents`](../../../packages/agents/AGENTS.md#adding-a-harness) and the server.

## Public entrypoints

- `./node`: the `opencode` `HarnessImplementation`; and, for the server's isolation test, its
  database (`opencodeDatabase`: the test environment keeps it in the run's own tree). The integration
  tests that run opencode go through the implementation.

## Invariants

- The pane's `OPENCODE_CONFIG_CONTENT` layers Corvi's MCP server over the user's own config, and
  the pane's skills folder's `skills/` onto its `skills` paths; a profile's skills section hides
  opencode's own skills by `skill` permission rules (the last matching rule wins).
