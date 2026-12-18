# @corvi/opencode-harness

## Owns

opencode's Corvi side, run in Corvi's server: the `opencode` implementation (a session made with its model, then opened), the config layer (`src/node/config.ts`), how its panes open (`src/launch.ts`), its global plugin link and transcripts read through its own CLI (`src/node/transcripts.ts`). Built-in profile: `opencode`.

## Does not own

The plugin opencode loads (`integrations/opencode/src`). The harness contract (`@corvi/agents/harnesses`), the registry, or which harness is the
default (the server's).

## Public entrypoints

- `./node`: the `opencode` `HarnessImplementation`; and, for the server's isolation test, its
  database (`opencodeDatabase`: the test environment keeps it in the run's own tree). The integration
  tests that run opencode go through the implementation; its own tests import its modules directly.

## Dependencies

`@corvi/agents` (the harness contract and what implementations share) and `@corvi/contracts`; `effect`.

## Invariants

- Exports one `HarnessImplementation` from `./node`; the server's registry
  (`apps/server/src/harnesses/registry.ts`) is the only application source that imports it (tests may).
- Pure modules in `src/`, Node ones in `src/node/`. A member the harness does not have is said
  (`"none"`), not left out.
- Its built-in profiles are `profiles/*.harness.md`, named by `builtinProfiles`; a file there is a
  chain end.
- The pane's `OPENCODE_CONFIG_CONTENT` layers Corvi's MCP server over the user's own config, and
  the pane's skills folder's `skills/` onto its `skills` paths; a profile's skills section hides
  opencode's own skills by `skill` permission rules (the last matching rule wins).

## Verification

`bun run typecheck`, `bun run lint`, `bun run boundaries`, `bun run test` (`test/`).
