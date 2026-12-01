# @corvi/pi

## Owns

Pi's agent-state reporter: `src/agent-state.ts`, the pi extension that publishes Corvi's agent
protocol (the status facts of docs/manual/terminals.md, via `corvi status`) from pi's own events —
working/waiting, the agent's name, the session's name, and the first sentence of the last answer.
It runs inside pi, not inside Corvi: `bun run extension:install:pi` symlinks the entry file into
pi's extensions directory (`scripts/extension.ts` owns the mechanics).

- `./cli-guide`: the CLI guide — the compact `corvi` pointer pi's system prompt gets behind the
  pane gate (`CORVI_CHANGE_ID`), so nothing appears outside Corvi. Its text is deliberately
  duplicated in `integrations/opencode/src/cli-guide.ts` (the two extensions import nothing from each other) and
  pinned equal by `test/server/cliGuide.test.ts`.
- `src/relay-core.ts`: the relay loop the turn relay runs (`src/turns.ts` keeps only the harness
  wiring) — the CLI protocol parsing, reconnect with exponential backoff and jitter, the log gate and
  the abortable waits. Byte-for-byte the same file as `integrations/opencode/src/relay-core.ts`, pinned
  by `test/server/relayParity.test.ts`: a fix goes into both copies, in the same commit.
- `./node/log`: the extension log sink — Corvi's own errors (a failed command, a failed publish)
  are appended to the app log (`CORVI_LOG`) rather than written to the pane's screen, which Corvi
  parses and persists. Duplicated in `integrations/opencode/src/node/log.ts` and pinned equal by
  `test/server/integrationLog.test.ts`.

## Does not own

Corvi's reader for the protocol (`@corvi/agents/presenter`), the vocabulary itself (stated in
docs/manual/terminals.md), or opencode's reporter (`integrations/opencode`). The two reporters
import nothing from each other: each is loaded by its agent outside Corvi's module graph, so
what they have in common (`relay-core.ts`, `cli-guide.ts`, `node/log.ts`) is copied and pinned
equal rather than shared.

## Public entrypoints

- `@corvi/pi/agent-state`: the extension module pi loads (default export) and its pure helpers
  (`firstSentence`, `textOf`).
- `@corvi/pi/cli-guide`: the guide module and its pure half (`guideText`, `applyGuide`).

## Dependencies

Type-only on `@earendil-works/pi-coding-agent` (pi provides the module at runtime). No `@corvi/*`
packages; the only Node built-in is `node:fs` (the log sink's synchronous append). Publishing is
`pi.exec("corvi", […])`, fire and forget.

## Verification

`bun run typecheck`, `bun run lint`, `bun run boundaries`, `bun run test`.
