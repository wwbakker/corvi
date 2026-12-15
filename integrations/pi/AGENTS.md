# @corvi/pi

## Owns

Pi's agent-state reporter: `src/agent-state.ts`, the pi extension that publishes Corvi's agent
protocol (the status facts of docs/manual/terminals.md, via `corvi status`) from pi's own events —
working/waiting (a settled run waits with `--reason done`, a failed one with `--reason input` and its
error, sent again without the reason when an older `corvi` refuses the option), the agent's name, the session's name, and the first sentence of the
last answer. It runs inside pi, not inside Corvi: `bun run extension:install:pi` symlinks the entry file into
pi's extensions directory (`scripts/extension.ts` owns the mechanics).

- `src/mcp.ts`: Corvi's tools — registers the `corvi mcp` server with `registerMcpServer` behind
  the pane gate (the pane's role, `src/pane-role.ts`), exposure `direct`, with a timeout past the 30 minutes a
  `subagent await` tool call may wait. Registered here rather than in the generated `mcp.json`, so a harness profile
  cannot drop it; `@corvi/pi-harness` (`harness/src/sections.ts`) keeps `builtin:mcp`, which runs it, on in every pane.
- `./cli-guide`: the fallback for a pi without `registerMcpServer` — the compact `corvi` CLI
  pointer pi's system prompt gets behind the pane gate instead of the tools.
- `src/pane-role.ts`: whose pane this is (a change's or a workspace's orchestrator's), the gate
  `mcp.ts` and `./cli-guide` switch on exhaustively. Byte-for-byte the same file as
  `packages/contracts/src/paneRole.ts` (`@corvi/contracts/pane-role`, which the CLI and the server
  use), pinned by `tests/integration/app/relayParity.test.ts`: a new role changes both in the same
  commit, and is then a compile error wherever it is not handled.
- `src/mcp-environment.ts`: the variables `corvi mcp` is started with (`CORVI_*` and
  `XDG_STATE_HOME`, the ones that are set). Byte-for-byte the same file as
  `packages/contracts/src/mcpEnvironment.ts` (`@corvi/contracts/mcp-environment`, which the server
  uses for opencode's registration), pinned by `tests/integration/app/relayParity.test.ts`.
- `src/relay-core.ts`: the relay loop the turn relay runs (`src/turns.ts` keeps only the harness
  wiring) — the CLI protocol parsing, reconnect with exponential backoff and jitter, the log gate and
  the abortable waits. Byte-for-byte the same file as `integrations/opencode/src/relay-core.ts`, pinned
  by `tests/integration/app/relayParity.test.ts`: a fix goes into both copies, in the same commit.
- `src/inbox-core.ts`: the inbox loop of a pane whose questions go through Corvi
  (`CORVI_QUESTIONS=corvi`): it waits in `corvi inbox next` and submits the notice it answers as a
  turn (`src/inbox.ts` keeps only the harness wiring). Byte-for-byte the same file as
  `integrations/opencode/src/inbox-core.ts`, pinned by the same parity test.
- `./node/log`: the extension log sink — Corvi's own errors (a failed command, a failed publish)
  are appended to the app log (`CORVI_LOG`) rather than written to the pane's screen, which Corvi
  parses and persists. Duplicated in `integrations/opencode/src/node/log.ts` and pinned equal by
  `tests/integration/app/integrationLog.test.ts`.

## The Corvi side

`harness/` is pi's Corvi side, `@corvi/pi-harness`: its `HarnessImplementation`, the generated
environment (the planner in `src/plan.ts` and the writer in `src/node/environment.ts`), its
transcripts and the built-in `pi` and `pi-bare` profiles. It runs in Corvi's server, not in pi.

## Does not own

Corvi's reader for the protocol (`@corvi/agents/presenter`), the vocabulary itself (stated in
docs/manual/terminals.md), or opencode's reporter (`integrations/opencode`). The two reporters
import nothing from each other: each is loaded by its agent outside Corvi's module graph, so
what they have in common (`relay-core.ts`, `node/log.ts`, `firstSentence`) is copied and pinned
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
