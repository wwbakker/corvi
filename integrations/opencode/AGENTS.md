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
  (`apps/server/harnesses/src/dress.blood`).
- Corvi's own errors go to the app log (`CORVI_LOG`), never to the pane's screen.

`src/relay-core.ts`, `src/inbox-core.ts`, `src/node/log.ts` and `firstSentence` are the same as pi's
([its notes](../pi/AGENTS.md)): a fix goes into both.

## Does not own

How opencode is started, its configuration in a pane, and its sessions (`apps/server/harnesses`). The words of the protocol ([the
manual](../../docs/manual/terminals.md#agent-status-and-the-reporter-protocol)).

## Dependencies

None: no packages, and of Node only `node:fs` (the log sink's synchronous append) and
`node:child_process` (the Corvi CLI).

## Verification

`tests/server/test/opencode.test.ts` runs the plugin in the installed opencode with a real server, and is skipped
without one: run it after an opencode update.
