# @corvi/antigravity

## Owns

The Antigravity CLI's (`agy`) agent-state reporter, a subagent's turn relay back to Corvi, and
Corvi's MCP server registration, as an agy plugin. It runs inside agy, not inside Corvi.

- `plugin/` holds exactly what agy loads. Nothing else may sit there: agy's validator warns about any file its loader
  ignores.
- agy loads plugins only from its own folder and cannot be given one per session, so
  `bun run extension:install:antigravity` links `plugin/` there. The hook answers at once outside a
  Corvi terminal.
- agy has hooks, not an in-process API. `plugin/bin/hook` gives each to `corvi hook antigravity <event>`
  (`apps/server/hooks`), which writes the state the event implies to a file, and one detached process per agy process
  publishes them in order. Neither ever fails agy: errors go to the Corvi log.
- In a subagent's pane, `Stop` relays the answer through an outbox that survives an unreachable server. Its retry budget
  must stay under the hook's timeout; `test/antigravityPlugin.test.ts` pins that.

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

How agy is started and trusted (`apps/server/harnesses`), the hooks themselves (`apps/server/hooks`), the words of the protocol
([the manual](../../docs/manual/terminals.md#agent-status-and-the-reporter-protocol)), or a subagent's messages, which the
server types into the pane.

## Verification

`tests/server/test/hooks.test.ts` runs the real hook and reporter under a stand-in agy. `test/antigravityPlugin.test.ts` pins
the plugin's files to the events that `apps/server/hooks` knows and its MCP server to `corvi mcp`, and runs `agy plugin validate
--strict` when `agy` is installed.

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
