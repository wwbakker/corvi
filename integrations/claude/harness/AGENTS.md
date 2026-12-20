# @corvi/claude-harness

## Owns

Claude Code's Corvi side, run in Corvi's server: the `claude` implementation (launch script, resume, effort), the plugin directory a pane names (`src/node/plugin.ts`), the per-session trust (`src/trustModel.ts`, `src/node/trust.ts`) and transcripts. Built-in profile: `claude`.

## Does not own

The plugin Claude Code loads (`integrations/claude`'s hooks and `src`), which it only names by path. The harness contract, the registry and the default are in
[`@corvi/agents`](../../../packages/agents/AGENTS.md#adding-a-harness) and the server.

## Public entrypoints

- `./node`: the `claude` `HarnessImplementation`; and, for tests outside the package, Corvi's
  plugin directory (`corviClaudePluginDir`: the plugin's and integration tests load it) and the configuration file the test environment isolates
  (`claudeGlobalConfigFile`).

## Invariants

- Claude Code's configuration is only ever changed under the changes root, only when an entry
  differs, and never replaced when it is not a JSON object.
- Corvi's skills reach a pane's claude as a plugin: the pane's skills folder (`CORVI_SKILLS_DIR`)
  goes into `CLAUDE_CODE_PLUGIN_DIRS` after Corvi's own plugin, and the manifest that makes it one
  (`corvi-skills`) is the implementation's `skills.folderFiles`. Claude Code's own skills cannot be
  hidden (`canHideOwn: false`).
