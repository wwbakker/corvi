# @corvi/opencode

## Owns

opencode's agent-state reporter: `src/agent-state.ts`, the opencode plugin that publishes Corvi's
agent protocol (the status facts of docs/manual/terminals.md, via `corvi status`) from opencode's
event stream — working/waiting, the agent's name, the session's title, and the first sentence of
the last answer. It runs inside opencode, not inside Corvi: `bun run extension:install:opencode`
symlinks the entry file into opencode's plugin directory (`scripts/extension.ts` owns the
mechanics). The plugin is the current `{ id, server }` module form; opencode's core-v2
`{ id, setup }` surface cannot be a reporter (no event subscription).

Corvi's tools are not this plugin's: opencode gets them from the `corvi mcp` server that every
pane's `OPENCODE_CONFIG_CONTENT` names (`@corvi/agents/node`'s `opencodeConfigContent`). The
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

## Does not own

Corvi's reader for the protocol (`@corvi/agents/presenter`), the vocabulary itself (stated in
docs/manual/terminals.md), or pi's reporter (`integrations/pi`). The two reporters import
nothing from each other: each is loaded by its agent outside Corvi's module graph, so what they
have in common (`relay-core.ts`, `node/log.ts`, `firstSentence`) is copied and pinned equal rather
than shared.

## Public entrypoints

- `@corvi/opencode/agent-state`: the plugin module opencode loads (default export) and its pure
  helpers (`firstSentence`, `trackAnswer`).

## Dependencies

Type-only on `@opencode-ai/plugin` (opencode provides the module at runtime). No `@corvi/*`
packages; the only Node built-in is `node:fs` (the log sink's synchronous append). Publishing is
the `BunShell` opencode hands the plugin (`input.$\`corvi …\``), fire and forget.

## Verification

`bun run typecheck`, `bun run lint`, `bun run boundaries`, `bun run test`.
