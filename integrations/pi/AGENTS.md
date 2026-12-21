# @corvi/pi

## Owns

Corvi's pi extension. It runs inside pi, not inside Corvi; every Corvi pane's generated agent
directory adds it. It publishes pi's state (`src/agent-state.ts`), registers Corvi's tools
(`src/mcp.ts`), relays a subagent's turns (`src/turns.ts`) and waits for inbox answers
(`src/inbox.ts`).

- Corvi's tools are registered here rather than in the generated `mcp.json`, so a harness profile
  cannot drop them; `@corvi/pi-harness` keeps `builtin:mcp`, which runs them, on in every pane. A pi
  without `registerMcpServer` gets `src/cli-guide.ts` instead: a pointer to the CLI.
- Corvi's own errors go to the app log (`CORVI_LOG`), never to the pane's screen, which Corvi parses
  and persists.

These files are copies, pinned equal by `tests/integration/app/`. A fix goes into every copy in the
same commit:

| File | Its twin |
| --- | --- |
| `src/pane-role.ts`, `src/mcp-environment.ts` | `packages/contracts/src/paneRole.ts`, `mcpEnvironment.ts` |
| `src/relay-core.ts`, `src/inbox-core.ts`, `src/node/log.ts` | `integrations/opencode/src/` |
| `firstSentence` | `integrations/opencode`, `integrations/claude`, `integrations/antigravity` |

## The Corvi side

`harness/` is pi's Corvi side, `@corvi/pi-harness`: its `HarnessImplementation`, the generated
environment (the planner in `src/plan.ts` and the writer in `src/node/environment.ts`), its
transcripts and the built-in `pi` and `pi-bare` profiles. It runs in Corvi's server, not in pi.

## Does not own

The protocol's vocabulary (docs/manual/terminals.md) or Corvi's reader for it
(`@corvi/agents/presenter`). It imports nothing from another integration: each is loaded by its agent
outside Corvi's module graph, which is why shared code is copied.

## Dependencies

Type-only on `@earendil-works/pi-coding-agent` (pi provides the module at runtime). No `@corvi/*`
packages; the only Node built-in is `node:fs` (the log sink's synchronous append). Publishing is
`pi.exec("corvi", […])`, fire and forget.
