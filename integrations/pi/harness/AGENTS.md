# @corvi/pi-harness

## Owns

pi's Corvi side, run in Corvi's server: the `pi` implementation (launch, resume by session id, pane environment, transcripts) and pi's generated agent directory — the planner (`src/plan.ts`, `src/sections.ts`, `src/paths.ts`) and its writer (`src/node/environment.ts`). Built-in profiles: `pi`, `pi-bare`.

## Does not own

The extension that runs inside pi (`integrations/pi/src`), which it only points every generated agent directory at. The harness contract (`@corvi/agents/harnesses`), the registry, or which harness is the
default (the server's).

## Public entrypoints

- `./node`: the `pi` `HarnessImplementation`; and, for tests outside the package, where Corvi's
  extension is (`corviExtensionDir`: the integration tests that run pi, the server's generation
  tests) and where pi keeps its sessions (`piSessionRoots`: the test environment isolates them).
  Its own tests import its modules directly.

## Dependencies

`@corvi/agents` (the harness contract and what implementations share) and `@corvi/contracts`; `effect`. Runtime: `@corvi/pi` (the extension directory, by path).

## Invariants

- Exports one `HarnessImplementation` from `./node`; the server's registry
  (`apps/server/src/harnesses/registry.ts`) is the only application source that imports it (tests may).
- Pure modules in `src/`, Node ones in `src/node/`. A member the harness does not have is said
  (`"none"`), not left out.
- Its built-in profiles are `profiles/*.harness.md`, named by `builtinProfiles`; a file there is a
  chain end.
- The generated plan is the single answer the launch writes and the page shows.
- Corvi's skills are planned with pi's own (`planSkills`): the ones the profile's skills section
  picks are listed in the generated settings by path, and shown in the view as `corvi-skills`. pi
  has no variable for extra skills, so a pane gets them only through its generated directory.

## Verification

`bun run typecheck`, `bun run lint`, `bun run boundaries`, `bun run test` (`test/`).
