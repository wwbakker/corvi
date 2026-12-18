# @corvi/antigravity-harness

## Owns

agy's Corvi side, run in Corvi's server: the `antigravity` implementation (continues its directory's conversation, trusted for the session) and its global plugin link. Built-in profile: `antigravity`.

## Does not own

The plugin agy loads (`integrations/antigravity/plugin` and `src`). The harness contract (`@corvi/agents/harnesses`), the registry, or which harness is the
default (the server's).

## Public entrypoints

- `./node`: the `antigravity` `HarnessImplementation`, and nothing else. Its own tests import its
  modules directly.

## Dependencies

`@corvi/agents` (the harness contract and what implementations share), and nothing else.

## Invariants

- Exports one `HarnessImplementation` from `./node`; the server's registry
  (`apps/server/src/harnesses/registry.ts`) is the only application source that imports it (tests may).
- Pure modules in `src/`, Node ones in `src/node/`. A member the harness does not have is said
  (`"none"`), not left out.
- Its built-in profiles are `profiles/*.harness.md`, named by `builtinProfiles`; a file there is a
  chain end.

## Verification

`bun run typecheck`, `bun run lint`, `bun run boundaries`, `bun run test` (`test/`).
