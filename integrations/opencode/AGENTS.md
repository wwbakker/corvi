# @corvi/opencode

## Owns

Corvi's opencode plugin: the agent-state reporter, the subagent relay and the inbox loop. It runs
inside opencode, not inside Corvi: `bun run extension:install:opencode` links the entry file into
opencode's plugin directory. It is the `{ id, setup }` form opencode 2 loads; opencode 1 is not
supported.

- opencode runs `setup` once per directory in one process, and every instance sees every event, so one
  instance works and the others stand by to take over (`src/index.ts`).
- `src/host.ts` types the plugin API by hand: no stable `@opencode-ai/plugin` release types it.
- A session is busy while a child session or a background shell of its own runs, and until that work
  wakes it (`src/sessions.ts`).
- A window's first prompt is submitted by the plugin, through opencode's server
  (`src/first-prompt.ts`): opencode's own `--prompt` can run on another model, or stay unsent.
- Corvi's tools are not this plugin's: opencode gets them from the pane's `OPENCODE_CONFIG_CONTENT`
  (`@corvi/opencode-harness`).
- Corvi's own errors go to the app log (`CORVI_LOG`), never to the pane's screen.

`src/relay-core.ts`, `src/inbox-core.ts`, `src/node/log.ts` and `firstSentence` are copies pinned equal
to other integrations' (the table in [pi's notes](../pi/AGENTS.md)): a fix goes into every copy in the
same commit.

## The Corvi side

`harness/` is opencode's Corvi side, `@corvi/opencode-harness`: its `HarnessImplementation`, the
config layer and the session CLI, its transcripts and the built-in `opencode` profile. It runs in
Corvi's server, not in opencode.

## Does not own

The protocol's vocabulary (docs/manual/terminals.md) or Corvi's reader for it
(`@corvi/agents/presenter`).

## Dependencies

None: no packages, and of Node only `node:fs` (the log sink's synchronous append) and
`node:child_process` (the Corvi CLI).

## Verification

`tests/integration/app/opencodeContract.test.ts` runs the plugin in the installed opencode, and is
skipped without one: run it after an opencode update.
