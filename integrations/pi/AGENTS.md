# @corvi/pi

## Owns

Corvi's pi extension. It runs inside pi, not inside Corvi; every Corvi pane's generated agent
directory adds it. It publishes pi's state (`src/agent-state.ts`), registers Corvi's tools
(`src/mcp.ts`), relays a subagent's turns (`src/turns.ts`) and waits for news in the inbox
(`src/inbox.ts`).

- Corvi's tools are registered here rather than in the generated `mcp.json`, so a harness profile
  cannot drop them; the server keeps `builtin:mcp`, which runs them, on in every pane. A pi
  without `registerMcpServer` gets `src/cli-guide.ts` instead: a pointer to the CLI.
- Corvi's own errors go to the app log (`CORVI_LOG`), never to the pane's screen, which Corvi parses
  and persists.

`src/relay-core.ts`, `src/inbox-core.ts`, `src/node/log.ts` and `firstSentence` are also in `integrations/opencode/src`: each is
loaded by its agent from its own folder. `test/same-as-opencode.test.ts` keeps them the same, so a fix goes into both.
`src/pane-role.ts` and `src/mcp-environment.ts` say what `apps/server` says too (`pane_role.blood` and what an MCP server is
given).

## Does not own

How pi is started, and the agent directory it gets (`apps/server/harnesses`). The words of the protocol ([the
manual](../../docs/manual/terminals.md#agent-status-and-the-reporter-protocol)).

## Dependencies

Type-only on `@earendil-works/pi-coding-agent` (pi provides the module at runtime). No `@corvi/*`
packages; the only Node built-in is `node:fs` (the log sink's synchronous append). Publishing is
`pi.exec("corvi", […])`, fire and forget.
