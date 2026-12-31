# @corvi/claude

## Owns

Claude Code's agent-state reporter, a subagent's turn relay, and Corvi's MCP server registration,
as a Claude Code plugin. It runs inside Claude Code, not inside Corvi. Nothing is installed: every
Corvi pane names this folder in `CLAUDE_CODE_PLUGIN_DIRS`.

- Claude Code has hooks, not an in-process API. `bin/hook` gives each to `corvi hook claude <event>`
  (`apps/server/hooks`), which writes the state the event implies to a file, and one detached process per Claude process
  publishes them in order. Neither ever fails Claude: errors go to the Corvi log, and without a `corvi` on the PATH nothing
  happens.
- In a subagent's pane, a settled turn is relayed through an outbox that survives an unreachable server. Its retry budget
  must stay under the hook's timeout; `test/claudePlugin.test.ts` pins that.
- `bin/ask-user-question` and `bin/own-subagents` are plain `sh` `PreToolUse` hooks that deny Claude's
  own question and agent tools where `CORVI_QUESTIONS` or `CORVI_SUBAGENTS` says so. Each says nothing
  in a subagent's pane.
- `bin/shell-env` is a plain `sh` `SessionStart` hook that gives each command of the Bash tool an empty stdin and the real
  `ls`, through `CLAUDE_ENV_FILE` ([why](../../docs/principles/decisions/agents-commands-read-nothing.decision.md)).
  Verified against `claude` 2.1.358, in bash and zsh.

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

## Invariants

- The Claude process is the hook's nearest non-shell ancestor. Verified against `claude` 2.1.333
  (it runs a hook through a shell that replaces itself); `tests/server/test/hooks.test.ts` runs hooks
  through a shell that stays alive too.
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
- A compaction leaves the state as it was. Claude Code runs `SessionStart` with `source` `compact` after each one, in the
  middle of a turn and for its own subagents too: read as `waiting`, it would tell the user that a working session is
  done. After a `/compact` at the prompt the session still waits: the summary it writes has a `turnPosition`, and is told
  from a turn by `isCompactSummary`. Verified in transcripts of `claude` 2.1.333 to 2.1.358.
- `timeout` (ms) in `.mcp.json` bounds an MCP tool call as a hard wall clock: past it Claude Code
  sends `notifications/cancelled`, and progress notifications do not extend it; 1860000 lets a
  30-minute `subagent await` be answered. Verified against `claude` 2.1.337 with
  `scripts/mcp-timeout-probe.ts`.

## Does not own

How Claude Code is started, trusted and given this plugin, and its transcripts (`apps/server/harnesses`). The hooks
themselves (`apps/server/hooks`). The words of the protocol ([the
manual](../../docs/manual/terminals.md#agent-status-and-the-reporter-protocol)). A subagent's messages: the server types
each into the pane, and the first one is an argument of the start.

## Verification

`tests/server/test/hooks.test.ts` runs the real hook and reporter under a stand-in Claude;
`test/claudePlugin.test.ts` pins the plugin's files to the events that `apps/server/hooks` knows.
