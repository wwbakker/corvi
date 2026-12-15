# @corvi/opencode

## Owns

Corvi's opencode plugin: the agent-state reporter, the subagent relay and the inbox loop. It runs
inside opencode, not inside Corvi: `bun run extension:install:opencode` symlinks the entry file into
opencode's plugin directory (`scripts/extension.ts` owns the mechanics). It is the `{ id, setup }`
form opencode 2 loads; opencode 1 is not supported.

- `src/index.ts`: the plugin. opencode runs `setup` once per directory in one process, and every
  instance sees every event, so one instance works and the others stand by to take over.
- `src/pane.ts`: the one event subscription, feeding the three parts.
- `src/host.ts`: the part of opencode's plugin API used here, typed by hand: no stable
  `@opencode-ai/plugin` release types it.
- `src/sessions.ts`: what opencode's sessions are doing, folded from its events. A session is busy
  while a child session or a background shell of its own runs, and until that work wakes it.
- `src/agent-state.ts`: publishes Corvi's agent protocol (the status facts of
  docs/manual/terminals.md, via `corvi status`) from those sessions.
- `src/first-prompt.ts`: a window's first prompt. Corvi opens an opencode window that starts on a
  prompt in a session it made with the profile's model, and names the session and the prompt in
  `CORVI_OPENCODE_SESSION_ID` and `CORVI_OPENCODE_FIRST_PROMPT` (the `opencode` implementation's
  `windowCommand`: `@corvi/opencode-harness`'s own `src/launch.ts`). The plugin submits the prompt once, through opencode's server: opencode's
  own `--prompt` can run on another model, or stay unsent.
- `src/turns.ts`, `src/inbox.ts`: the wiring of the two loops below. The relay prompts the session
  `CORVI_OPENCODE_SESSION_ID` names, which the launch sets (`@corvi/opencode-harness`).
- `src/node/corvi.ts`: runs the Corvi CLI.

Corvi's tools are not this plugin's: opencode gets them from the `corvi mcp` server that every
pane's `OPENCODE_CONFIG_CONTENT` names (the `opencode` implementation's `paneEnvironment`: `@corvi/opencode-harness`'s own
`src/node/config.ts`). The
reporter's `firstSentence` is pinned equal to pi's and Claude's by
`tests/integration/app/reporterProtocol.test.ts`.

- `src/relay-core.ts`: the relay loop the turn relay runs (`src/turns.ts` keeps only the harness
  wiring) — the CLI protocol parsing, reconnect with exponential backoff and jitter, the log gate and
  the abortable waits. Byte-for-byte the same file as `integrations/pi/src/relay-core.ts`, pinned
  by `tests/integration/app/relayParity.test.ts`: a fix goes into both copies, in the same commit.
- `src/inbox-core.ts`: the inbox loop of a pane whose questions go through Corvi
  (`CORVI_QUESTIONS=corvi`): it waits in `corvi inbox next` and submits the notice it answers as a
  turn (`src/inbox.ts` keeps only the harness wiring). Byte-for-byte the same file as
  `integrations/pi/src/inbox-core.ts`, pinned by the same parity test.
- `./node/log`: the extension log sink — Corvi's own errors (a failed command, a failed publish)
  are appended to the app log (`CORVI_LOG`) rather than written to the pane's screen, which Corvi
  parses and persists. Duplicated in `integrations/pi/src/node/log.ts` and pinned equal by
  `tests/integration/app/integrationLog.test.ts`.

## The Corvi side

`harness/` is opencode's Corvi side, `@corvi/opencode-harness`: its `HarnessImplementation`, the
config layer and the session CLI, its transcripts and the built-in `opencode` profile. It runs in
Corvi's server, not in opencode.

## Does not own

Corvi's reader for the protocol (`@corvi/agents/presenter`), the vocabulary itself (stated in
docs/manual/terminals.md), or pi's reporter (`integrations/pi`). The two reporters import
nothing from each other: each is loaded by its agent outside Corvi's module graph, so what they
have in common (`relay-core.ts`, `node/log.ts`, `firstSentence`) is copied and pinned equal rather
than shared.

## Public entrypoints

- `src/index.ts`: the plugin module opencode loads (default export).
- `@corvi/opencode/agent-state`: the reporter and its pure helpers (`firstSentence`, `paneStatus`,
  `statusArgs`).
- `@corvi/opencode/turns`: the relay's wiring.

## Dependencies

None: no packages, and of Node only `node:fs` (the log sink's synchronous append) and
`node:child_process` (the Corvi CLI).

## Verification

`bun run typecheck`, `bun run lint`, `bun run boundaries`, `bun run test`.
`tests/integration/app/opencodeContract.test.ts` runs the plugin in the installed opencode, and is
skipped without one: run it after an opencode update.
