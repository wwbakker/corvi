# @corvi/claude

## Owns

Claude Code's agent-state reporter, a subagent's turn relay, and Corvi's MCP server registration,
as a Claude Code plugin. It runs inside Claude Code, not inside Corvi. Nothing is installed: every
Corvi pane names this folder in `CLAUDE_CODE_PLUGIN_DIRS`.

- Claude Code has hooks, not an in-process API. Each hook writes the state its event implies to a file
  (`src/node/hook.ts`), and one detached process per Claude process publishes them in order
  (`src/node/reporter.ts`). Neither ever fails Claude: errors go to the Corvi log.
- In a subagent's pane, a settled turn is relayed through an outbox that survives an unreachable server
  (`src/node/turn-outbox.ts`). Its retry budget must stay under the hook's timeout;
  `test/claudePlugin.test.ts` pins that.
- `bin/ask-user-question` and `bin/own-subagents` are plain `sh` `PreToolUse` hooks that deny Claude's
  own question and agent tools where `CORVI_QUESTIONS` or `CORVI_SUBAGENTS` says so. Each says nothing
  in a subagent's pane.

`src/node/turn-outbox.ts`, `reporter-files.ts` and `processes.ts` are byte-for-byte the same as
`integrations/antigravity`'s, and `firstSentence` and `src/node/log.ts` equal to the other
integrations', pinned by `tests/integration/app/`: a fix goes into every copy in the same commit.

What is easy to break:

- **A failed lookup is not an answer.** A process listing that fails, or a reporter whose command line
  cannot be read, is unknown, not absent: taking it for a dead reporter is how reporters multiplied
  under load (215 for three panes). An owner that cannot be found is not guessed either.
- **The children baseline** for an approved command is taken by the blocking hook when it writes the
  state, not by the reporter after it has published: a command approved in between would be missed.
- **A turn's idempotency key** includes the event: a `StopFailure`'s own entry may not be in the
  transcript yet, and its key could otherwise repeat the `Stop` before it and be dropped as a replay.
- After a usage limit Claude Code goes on by itself at the reset (a `user` entry with `origin`
  `auto-continuation`), and the server gives that answer to the failed turn.
- No hook runs on an Esc interrupt, so such a turn never settles.

## The Corvi side

`harness/` is Claude Code's Corvi side, `@corvi/claude-harness`: its `HarnessImplementation`, the
plugin directory a pane names, the per-session trust, its transcripts and the built-in `claude`
profile. It runs in Corvi's server, not in Claude Code.

## Invariants

- The Claude process is the hook's nearest non-shell ancestor. Verified against `claude` 2.1.333
  (it runs a hook through a shell that replaces itself); `test/claudeHook.test.ts` runs hooks
  through a wrapper shell that stays alive, so a change in that shape is caught.
- Blocked on a prompt reads `waiting` (nothing is happening, so a power-off may proceed) with
  reason `input`, like a failed turn; a stop reads `waiting` with reason `done`; anything that shows
  the turn going on reads `working`. A `corvi` that refuses `--reason` (older than the plugin) is
  sent the same state again without it. A false `working` (an Esc interrupt) is accepted; a
  false `waiting` while work runs is not.
- A `Stop` whose `background_tasks` lists work in flight reads `working`: that work wakes the
  session when it finishes. Scheduled wake-ups (`session_crons`) do not count. Both fields, and the
  transcript's `turnPosition`, were verified against `claude` 2.1.333; without them a stop reads
  `waiting` as before. Each listed task wakes the session when it ends (a shell killed from outside
  too, as `failed`). A task that never wakes it (an armed monitor until it times out) keeps the
  pane working: the accepted false `working`. An artifact watch is the exception, and is not
  counted: Claude Code arms one by itself on every publish (`live updates for artifact <url>
  (auto-armed on publish)`, read from the `claude` 2.1.337 binary and a traced `Stop`) and keeps it
  for the rest of the session, so counting it left the pane working for ever and no inbox answer
  was ever typed in. It is told by that description; its `type` in a `Stop` is not known.
  `StopFailure` carries no `background_tasks`, so a
  failed turn reads `waiting` until its work wakes the session: a known false `waiting`.
- `timeout` (ms) in `.mcp.json` bounds an MCP tool call as a hard wall clock: past it Claude Code
  sends `notifications/cancelled`, and progress notifications do not extend it; 1860000 lets a
  30-minute `subagent await` be answered. Verified against `claude` 2.1.337 with
  `scripts/mcp-timeout-probe.ts`.

## Does not own

Corvi's reader for the protocol (`@corvi/agents/presenter`), the vocabulary (docs/manual/
terminals.md), the pane environment that loads the plugin (apps/server), or a subagent's message
delivery: the server types each message into the pane (`apps/server/src/subagents/server/typed.ts`),
and the first one is the launch's prompt argument (the `claude` implementation's `subagent.launch`, `@corvi/claude-harness/node`).

## Dependencies

None at run time: no `@corvi/*` package and no Claude Code SDK (the tests use `@corvi/agents`,
`@corvi/claude-harness` and `@corvi/test-support`). Node built-ins only (`node:child_process`,
`node:fs`, `node:os`, `node:path`, `node:url`). The code must run under Node's type stripping: no
enums, namespaces or parameter properties, and `.ts` import extensions.

## Verification

`test/claudeHook.test.ts` runs the real hook and reporter under a stand-in Claude;
`test/claudePlugin.test.ts` pins the plugin's files to the events the reporter knows.
