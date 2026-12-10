# @corvi/agents

## Owns

Corvi-facing agent vocabulary and models: subagent profiles and instances, harness profiles,
scoped discovery, chain resolution, and the Pi agent-directory generator. Pure modules are
browser-safe; OS access stays behind `src/node/**`.

## Does not own

Terminal mechanics (that is `@corvi/terminals`), server wiring or HTTP (apps/server), the
browser page (apps/web), or an agent's SDK types. A harness profile's fields are the contract;
the generator writes the files, the server decides when.

## Public entrypoints

- `./subagent-profile`, `./fields`, `./subagent-profile-discovery`: subagent profiles, and both
  profile kinds' field specs (`subagentProfileFields`, `harnessProfileFields`) that the docs panel,
  the form and the text editor's completion read
- `./harness-profile`, `./harness-profile-fields`, `./harness-profile-discovery`: harness-profile
  vocabulary, discovery, chains and warnings
- `./environment-generation`: the pure plan (settings, mcp, AGENTS.md, symlinks, resolved view)
- `./harness`, `./instance`, `./presenter`, `./transcripts`: the program launcher (including agy's
  session-only trust, claude's resume-else-create — `--resume`, then `--session-id` only when that
  fails, so a crash cannot fork a second session — and the bytes that type a turn into a pane whose
  harness has no relay inside) and derived state
- `./claude-trust`: which directories a claude Corvi starts is trusted for in Claude Code's
  configuration (the changes root, and a repository root under it) and which entries under the
  changes root are forgotten; `./node`'s `trustClaudeDirectory` reads and writes the file, and
  `claudeAccountEnvironment` resolves the `CLAUDE_CONFIG_DIR` of the Omarchy account a claude
  will run as
- `./transcripts`: also the live sessions a change's harness windows can resume
  (`AgentTranscripts.sessions`), read from the harnesses' own stores without copying them
- `./node`: profile readers, the instance store, transcripts and the generator's I/O, and where
  Corvi's Claude Code plugin is (`corviClaudePluginDir`, `claudePluginDirs` for the pane's
  `CLAUDE_CODE_PLUGIN_DIRS`)

## Invariants

- Parsing is pure and total; discovery skips a malformed file with its reasons.
- The shipped subagent profiles (`builtins/*.md`) are copied into the user's files by the server:
  changing one means appending its new hash to `SHIPPED_TEXTS`
  (`apps/server/src/settings/server/shippedTexts.ts`), so untouched copies are updated.
- Built-in harness-profile ids are chain ends and cannot be replaced by a user file.
- `harness:` names the program; `basedOnHarnessProfile:` names the profile. One key, one meaning.
- `enabled` belongs to the file, never the chain: a harness profile turned off still resolves as a
  base, and discovery keeps off files (they still shadow their id); offering is the caller's.
- The generated plan is the single answer the launch writes and the page shows; names and
  paths resolve against the base agent directory and `~/.agents/skills`.
- Writes are atomic per file and symlinks are swapped by rename.
- Claude Code's configuration is only ever changed under the changes root, only when an entry
  differs, and never replaced when it is not a JSON object.

## Verification

`bun run typecheck`, `bun run lint`, `bun run boundaries`, `bun run test`.
