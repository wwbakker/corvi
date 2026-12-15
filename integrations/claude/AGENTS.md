# @corvi/claude

## Owns

Claude Code's agent-state reporter, a subagent's turn relay, and Corvi's MCP server registration,
as a Claude Code plugin:
`.claude-plugin/plugin.json`, `hooks/hooks.json`, `.mcp.json` (Corvi's tools: `corvi mcp`, from the
pane's `PATH`), the hook shim `bin/hook`, and the TypeScript behind it. It runs
inside Claude Code, not inside Corvi. Nothing is installed: every Corvi pane names this folder in
`CLAUDE_CODE_PLUGIN_DIRS` (the server's pane environment, `apps/server/src/terminals/server/
window-env.ts`, through the `claude` implementation's `paneEnvironment`: `@corvi/claude-harness`'s own
`src/node/plugin.ts`), which Claude Code loads like a `--plugin-dir`.

Two `PreToolUse` hooks are plain `sh` and not the reporter's: `bin/ask-user-question` denies Claude's
own question tool where `CORVI_QUESTIONS=corvi`, and `bin/own-subagents` its own `Agent` (`Task`) and
`Workflow` where `CORVI_SUBAGENTS` is `corvi` or `none`. Each says nothing in a subagent's pane.

Claude Code has hooks, not an in-process API, so the reporter is two halves:

- `src/node/hook.ts` (run by `bin/hook <HookEvent>` for every subscribed event): turns the event
  into the state it implies (`src/agent-state.ts`'s `stateAfter`), writes it to the session's state
  file under its lock, and starts the reporter when none is known to be running. On `Stop` and `SessionStart` it reads the transcript's tail
  for the session's title (and for the answer when the input has none). In a subagent's pane
  (`CORVI_SUBAGENT_ID`), a `Stop` with nothing in the background or a `StopFailure` is a settled
  turn (`settledTurn`): the hook relays it with `corvi subagent turn` and waits for it. The turn
  goes to the subagent's outbox first and is retried inside the hook's budget
  (`src/node/turn-outbox.ts`, 15 seconds), well inside the hook's 30-second timeout
  (`test/claudePlugin.test.ts` pins the two); one Corvi did not take by then stays there for
  the reporter, and one Corvi refuses for good (an unknown subagent) is dropped with a log line.
  The idempotency key is the event, the session and the transcript's last entry (a turn without
  them gets a nonce made up for that stop): a `StopFailure`'s
  own entry may not be written yet when the hook reads the file, and without the event its key could
  repeat the `Stop` before it, and be dropped as a replay. A `StopFailure` is relayed as a failed turn
  (`--failed=<reason>`, Claude Code's own line in `last_assistant_message`, else its `error` code; read
  from the `claude` 2.1.337 binary); a `corvi` that refuses the option is sent the turn without it.
  After a usage limit Claude Code goes on by itself at the reset (a `user` entry with `origin`
  `auto-continuation`), and the server gives that answer to the failed turn. Claude Code runs no hook on an Esc interrupt, so such a turn never settles:
  closing the window and opening it again lets Continue take it over. It never publishes and never fails Claude: errors go to the Corvi log.
- `src/node/reporter.ts`: one detached process per Claude process — the only publisher, so states
  go out in the order they were written — publishing each new state and the heartbeat while
  working through `corvi status … --name claude`, trying a state Corvi did not take again after a
  backoff. In a subagent's pane it also delivers what waits in the outbox, oldest first, until
  Corvi takes it. While a turn is blocked on a prompt it watches
  Claude's children: a new one is the approved command, and turns the state back to working (no
  hook fires on approval). The baseline is the children the blocking hook listed when it wrote the
  state (`childrenAtPrompt`), not a listing the reporter takes once it has published the prompt:
  a command approved and started during that publish was in such a baseline, and the pane read
  `waiting` for its whole run. A command approved before the hook has listed the children is still
  missed until its `PostToolUse`: a known false `waiting`, a process start long. After a turn stops it watches the transcript from just after the
  turn's last answer: a `user` entry that opens a turn (`turnPosition`) is a session woken without
  a hook (a finished background task, a scheduled wake-up), and turns the state back to working.
  It lives as long as its Claude process, then publishes `clear`
  if the session did not, removes its files, keeps delivering queued turns for a grace period and
  exits; on start it sweeps leftovers of reporters that died, and turns nobody delivered for a day.
  Nothing stops it from outside, but it re-reads its pid file every tick: when another reporter
  has taken it, it exits at once, publishing nothing and leaving the files (and the outbox) to that
  one. A run of failed publishes is logged once, and once more when one lands.
- `src/node/turn-outbox.ts`: the turn outbox (`$XDG_STATE_HOME/corvi/claude-reporter/outbox/
  <subagent>/<key>.json`), one file per turn, belonging to the subagent so a later Claude in the
  pane drains what an earlier one left. Duplicated byte for byte in `integrations/antigravity` and
  pinned by `tests/integration/app/relayParity.test.ts`.

- `src/node/reporter-files.ts`: the shared files (`$XDG_STATE_HOME/corvi/claude-reporter/<session>-<pid>.
  {json,lock,pid}`): locked, numbered state writes; the pid-file claim (hard link, so exactly one
  reporter wins and nobody reads an empty file); a holder is `running` while it is alive *and*
  still a reporter, `stopped` when it is dead or another program, and `unknown` when it is alive but
  its command line cannot be read. Only `stopped` is acted on (a new reporter started, a pid file
  taken over, leftovers swept): a failed lookup taken for a dead reporter is how reporters
  multiplied under load (215 for three panes).
  Duplicated byte for byte in `integrations/antigravity` and pinned by
  `tests/integration/app/relayParity.test.ts`.
- `src/node/state.ts`: what is Claude's own about those files: their directory, and reading a state.
- `src/node/processes.ts`: process lookups — the hook's owner (its nearest ancestor that is not a
  shell or wrapper) and a pid's command line — read from `/proc` where it exists (no process
  started, so it holds up under load), else from `ps`. An owner that cannot be found (a failed
  lookup, only wrappers within the walk's limit, or an orphan's new parent: init or `systemd --user`)
  is not guessed: a wrapper shell's own reporter cleared the pane when the shell exited, and one for
  `systemd` would outlive Claude. The hook then reports nothing for that event (a turn to relay still
  goes). Duplicated byte for byte in `integrations/antigravity` and pinned by
  `tests/integration/app/relayParity.test.ts`: a fix goes into both copies, in the same commit.
- `src/node/children.ts`: Claude's children, with the lookups of `processes.ts`. A listing that
  fails answers nothing: an empty one taken for a real one made every child already there look new.
- `firstSentence` is deliberately duplicated in `integrations/pi` and `integrations/opencode` and
  pinned equal by `tests/integration/app/reporterProtocol.test.ts`.
- `./node/log`: the extension log sink, duplicated likewise and pinned by
  `tests/integration/app/integrationLog.test.ts`.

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

## Public entrypoints

- `@corvi/claude/agent-state`: the pure event semantics and publish decisions (`stateAfter`,
  `numbered`, `shouldPublish`, `resumedAfterPrompt`, `statusArgs`, `firstSentence`,
  `lastAssistantText`, `sessionTitle`, `lastEntryUuid`, `settledTurn` and its `SettledTurn`,
  `turnArgs`).
- `bin/hook`: what `hooks/hooks.json` runs; it exits at once outside a Corvi terminal and otherwise
  runs `src/node/hook.ts` with Node (type stripping) or Bun, like the `corvi` CLI's shim.

## Dependencies

None at run time: no `@corvi/*` package and no Claude Code SDK (the tests use `@corvi/agents`,
`@corvi/claude-harness` and `@corvi/test-support`). Node built-ins only (`node:child_process`,
`node:fs`, `node:os`, `node:path`, `node:url`). The code must run under Node's type stripping: no
enums, namespaces or parameter properties, and `.ts` import extensions.

## Verification

`bun run typecheck`, `bun run lint`, `bun run boundaries`, `bun run test` (`test/claudeHook.test.ts`
runs the real hook and reporter under a stand-in Claude — order, title, an approved prompt, hooks
at once, a subagent's relayed turns; `test/claudePlugin.test.ts` pins the
plugin's files to the events the reporter knows, and its MCP server to `corvi mcp`).
