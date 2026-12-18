# @corvi/antigravity

## Owns

The Antigravity CLI's (`agy`) agent-state reporter, a subagent's turn relay back to Corvi, and
Corvi's MCP server registration, as an agy plugin: `plugin/` holds exactly what agy loads — `plugin.json`, `hooks.json`,
`mcp_config.json` (Corvi's tools: `corvi mcp`, from the pane's `PATH`) and the hook shim
`bin/hook` — and `src/` the TypeScript behind it. Nothing else may sit in `plugin/`: agy's validator
warns about any file its loader ignores (this file, for one). It runs inside agy, not inside Corvi. agy loads plugins only from its own folder and
cannot be given one per session, so `bun run extension:install:antigravity` links `plugin/` as
`~/.gemini/config/plugins/corvi` (`scripts/extension.ts` owns the mechanics); the hook answers at
once outside a Corvi terminal.

agy has hooks, not an in-process API. Each hook gets its event as JSON on stdin and answers JSON on
stdout; `{}` changes nothing for the events used here. The reporter is two halves, the same shape
as `integrations/claude`'s:

- `src/node/hook.ts` (run by `plugin/bin/hook <HookEvent>`): answers `{}` first, turns the event into the
  state it implies (`src/agent-state.ts`'s `stateAfter`), writes it to the session's state file
  under its lock, and starts the reporter when none is known to be running. On `Stop` it reads the transcript
  (`transcriptPath`) for the title (the first request's first sentence) and the answer. In a
  subagent's pane (`CORVI_SUBAGENT_ID`), a `Stop` with nothing left in flight relays the whole
  answer with `corvi subagent turn`, keyed by the conversation and its last step (or, when the
  transcript names no step, by a nonce made up for that stop). A run that ended on an error is relayed
  as a failed turn (`--failed=<reason>`). The turn goes to the subagent's
  outbox first and is retried inside the hook's budget (`src/node/turn-outbox.ts`); one Corvi
  did not take by then stays there for the reporter. `test/antigravityPlugin.test.ts` pins
  the `Stop` timeout above the budget. It never fails agy: errors go to the Corvi log.
- `src/node/reporter.ts`: one detached process per agy process — the only publisher, so states go
  out in the order they were written — publishing each new state and the heartbeat while working
  through `corvi status … --name antigravity`, and trying a state Corvi did not take again after a
  backoff. In a subagent's pane it also delivers what waits in the outbox, oldest first, until
  Corvi takes it. It lives as long as its agy process, then publishes `clear`, removes its files,
  keeps delivering queued turns for a grace period and exits; on start it sweeps leftovers of
  reporters that died, and turns nobody delivered for a day. A reporter whose pid file another
  reporter has taken exits at once, publishing nothing and leaving the files (and the outbox) to
  it. A run of failed publishes is logged once, and once more when one lands.
- `src/node/turn-outbox.ts`: the turn outbox (`$XDG_STATE_HOME/corvi/antigravity-reporter/outbox/
  <subagent>/<key>.json`), byte-for-byte the same as `integrations/claude`'s
  (`tests/integration/app/relayParity.test.ts`).
- `src/node/reporter-files.ts`: the shared files
  (`$XDG_STATE_HOME/corvi/antigravity-reporter/<session>-<pid>.{json,lock,pid}`) and the rule for a
  pid file's holder, byte-for-byte the same as `integrations/claude`'s
  (`tests/integration/app/relayParity.test.ts`).
- `src/node/state.ts`: what is agy's own about those files: their directory, and reading a state.
- `src/node/processes.ts`: the process lookups (the hook's owner, a pid's command line), byte-for-byte
  the same as `integrations/claude`'s (`tests/integration/app/relayParity.test.ts`). An owner that
  cannot be found is not guessed, and the hook then reports nothing for that event.
- `firstSentence` and `./node/log` are deliberately duplicated from the other integrations and
  pinned equal by `tests/integration/app/reporterProtocol.test.ts` and `tests/integration/app/integrationLog.test.ts`.

The other half of a subagent's relay is the server's: agy has no way to submit a turn from inside,
so `apps/server` delivers each inbound message — the first on agy's command line (`-i`, from
`launchPrompt`), the rest typed into the pane (`subagents/server/typed.ts`). The plugin only relays
the settled reply.

## The Corvi side

`harness/` is agy's Corvi side, `@corvi/antigravity-harness`: its `HarnessImplementation` and the
built-in `antigravity` profile. It runs in Corvi's server, not in agy.

## Invariants

Verified against `agy` 1.5.22 unless a bullet names a later version:

- The agy process is the hook's nearest non-shell ancestor (agy runs a hook as its own child).
- `PreInvocation` runs before every model call, including a wake-up after background work, so it
  means working; no transcript has to be watched. `Stop` with `fullyIdle: false` still means
  working: that work wakes the session. An Esc interrupt stops (`USER_CANCELED`) and reads waiting.
- A `Stop` input says why the loop ended: `terminationReason` (`NO_TOOL_CALL`, `MAX_INVOCATIONS`,
  `ERROR`, `USER_CANCELED`, `TERMINAL_STEP_TYPE`) and `error`, "present if stopped due to error".
  Taken from the hook documentation built into the `agy` 1.5.25 binary ("`Stop` Contract"), not
  from a captured stop: both are read loosely, and an input without them reads as a normal end. A
  run that fails at its first model call (HTTP 429, quota reached) leaves the transcript with the
  `USER_INPUT` step and nothing after it, so the error is all there is to relay.
- The plugin never subscribes to `PreToolUse`: an answer without a `decision` denies the tool.
- A plugin hook command must be a bare executable or a `./` path inside the plugin, and runs with
  the plugin folder as its working directory.
- `SessionStart` runs for a new conversation, not for one resumed with `--continue` or `-r`.
- A turn blocked on a permission prompt reads working: agy has no hook for it. That is the accepted
  side (a false working delays a power-off; a false waiting would not).
- `timeoutSeconds` in a plugin's `mcp_config.json` bounds an MCP tool call as a hard wall clock:
  past it agy sends `notifications/cancelled`, and progress notifications do not extend it; 1860
  lets a 30-minute `subagent await` be answered. Verified against `agy` 1.5.25 with
  `scripts/mcp-timeout-probe.ts`.

## Does not own

Corvi's reader for the protocol (`@corvi/agents/presenter`), the vocabulary (docs/manual/
terminals.md), the launch flags and session-only trust (`@corvi/antigravity-harness`), or the typing of
inbound messages (apps/server).

## Public entrypoints

- `@corvi/antigravity/agent-state`: the pure event semantics and publish decisions (`stateAfter`,
  `numbered`, `shouldPublish`, `statusArgs`, `turnArgs`, `firstSentence`, `lastAnswerText`,
  `sessionTitle`).
- `plugin/bin/hook`: what `plugin/hooks.json` runs.

## Dependencies

None: no `@corvi/*` package. Node built-ins only (`node:child_process`, `node:fs`, `node:os`,
`node:path`, `node:url`). The code must run under Node's type stripping: no enums, namespaces or
parameter properties, and `.ts` import extensions.

## Verification

`bun run typecheck`, `bun run lint`, `bun run boundaries`, `bun run test`
(`test/antigravityHook.test.ts` runs the real hook and reporter under a stand-in agy;
`test/antigravityPlugin.test.ts` pins the plugin's files to the events the reporter knows,
its MCP server to `corvi mcp`, and runs `agy plugin validate --strict` when `agy` is installed).

To check something against a real `agy` unattended, allow only the tools the check needs, for that
session:

```sh
agy --settings '{"permissions":{"allow":["mcp(<plugin>_<server>/<tool>)"]}}' -p "<prompt>"
```

`--settings` is never saved. Keep `-p` last: it takes the next word as its prompt. Print mode cannot
ask, so it denies a tool that needs a permission no rule allows, and the error offers
`--dangerously-skip-permissions`. Do not use that: it approves every tool, and Claude Code's auto
mode may block the command. Verified against `agy` 1.5.25; `scripts/mcp-timeout-probe.ts` has a
complete example in its header.
