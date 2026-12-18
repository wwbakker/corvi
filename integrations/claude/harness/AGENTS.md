# @corvi/claude-harness

## Owns

Claude Code's Corvi side, run in Corvi's server: the `claude` implementation (launch script, resume, effort), the plugin directory a pane names (`src/node/plugin.ts`), the per-session trust (`src/trustModel.ts`, `src/node/trust.ts`) and transcripts. Built-in profile: `claude`.

## Does not own

The plugin Claude Code loads (`integrations/claude`'s hooks and `src`), which it only names by path. The harness contract (`@corvi/agents/harnesses`), the registry, or which harness is the
default (the server's).

## Public entrypoints

- `./node`: the `claude` `HarnessImplementation`; and, for tests outside the package, Corvi's
  plugin directory (`corviClaudePluginDir`: the plugin's and integration tests load it) and the configuration file the test environment isolates
  (`claudeGlobalConfigFile`). Its own tests import its modules directly.

## Dependencies

`@corvi/agents` (the harness contract and what implementations share) and `@corvi/contracts`; `effect`. Runtime: `@corvi/claude` (the plugin directory, by path).

## Invariants

- Exports one `HarnessImplementation` from `./node`; the server's registry
  (`apps/server/src/harnesses/registry.ts`) is the only application source that imports it (tests may).
- Pure modules in `src/`, Node ones in `src/node/`. A member the harness does not have is said
  (`"none"`), not left out.
- Its built-in profiles are `profiles/*.harness.md`, named by `builtinProfiles`; a file there is a
  chain end.
- Claude Code's configuration is only ever changed under the changes root, only when an entry
  differs, and never replaced when it is not a JSON object.
- Corvi's skills reach a pane's claude as a plugin: the pane's skills folder (`CORVI_SKILLS_DIR`)
  goes into `CLAUDE_CODE_PLUGIN_DIRS` after Corvi's own plugin, and the manifest that makes it one
  (`corvi-skills`) is the implementation's `skills.folderFiles`. Claude Code's own skills cannot be
  hidden (`canHideOwn: false`).

## Verification

`bun run typecheck`, `bun run lint`, `bun run boundaries`, `bun run test` (`test/`).
