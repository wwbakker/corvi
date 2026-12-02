# @corvi/opencode

## Owns

opencode's agent-state reporter: `src/agent-state.ts`, the opencode plugin that publishes Corvi's
agent protocol (the status facts of docs/manual/terminals.md, via `corvi status`) from opencode's
event stream — working/waiting, the agent's name, the session's title, and the first sentence of
the last answer. It runs inside opencode, not inside Corvi: `bun run extension:install:opencode`
symlinks the entry file into opencode's plugin directory (`scripts/extension.ts` owns the
mechanics). The plugin is the current `{ id, server }` module form; opencode's core-v2
`{ id, setup }` surface cannot be a reporter (no event subscription).

- `./cli-guide`: the CLI guide — the compact `corvi` pointer the system prompt gets behind the
  pane gate (`CORVI_CHANGE_ID`), so nothing appears outside Corvi. Its text is deliberately
  duplicated in `integrations/pi/src/cli-guide.ts` (the two extensions import nothing from each other) and pinned
  equal by `test/server/cliGuide.test.ts`.
- `src/relay-core.ts`: the relay loop the turn relay runs (`src/turns.ts` keeps only the harness
  wiring) — the CLI protocol parsing, reconnect with exponential backoff and jitter, the log gate and
  the abortable waits. Byte-for-byte the same file as `integrations/pi/src/relay-core.ts`, pinned
  by `test/server/relayParity.test.ts`: a fix goes into both copies, in the same commit.
- `./node/log`: the extension log sink — Corvi's own errors (a failed command, a failed publish)
  are appended to the app log (`CORVI_LOG`) rather than written to the pane's screen, which Corvi
  parses and persists. Duplicated in `integrations/pi/src/node/log.ts` and pinned equal by
  `test/server/integrationLog.test.ts`.

## Does not own

Corvi's reader for the protocol (`@corvi/agents/presenter`), the vocabulary itself (stated in
docs/manual/terminals.md), or pi's reporter (`integrations/pi`). The two reporters import
nothing from each other: each is loaded by its agent outside Corvi's module graph, so what they
have in common (`relay-core.ts`, `cli-guide.ts`, `node/log.ts`) is copied and pinned equal rather
than shared.

## Public entrypoints

- `@corvi/opencode/agent-state`: the plugin module opencode loads (default export) and its pure
  helpers (`firstSentence`, `trackAnswer`).
- `@corvi/opencode/cli-guide`: the guide module and its pure half (`guideText`, `applyGuide`).

## Dependencies

Type-only on `@opencode-ai/plugin` (opencode provides the module at runtime). No `@corvi/*`
packages; the only Node built-in is `node:fs` (the log sink's synchronous append). Publishing is
the `BunShell` opencode hands the plugin (`input.$\`corvi …\``), fire and forget.

## Verification

`bun run typecheck`, `bun run lint`, `bun run boundaries`, `bun run test`.
