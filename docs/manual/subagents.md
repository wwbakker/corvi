# Subagents

A **subagent** is a visible, persistent agent session that belongs to a change — a conversation,
not a job. An orchestrating agent (or you) delegates work to it, reads its replies, and continues
the conversation. It is a normal terminal window running pi, opencode, Claude Code or agy (the
Antigravity CLI), so you can watch it and type into it; the difference is that Corvi knows it as a
named participant in the change.

Everything a subagent can do is in the command line, `corvi subagent …`, and for an agent in a
Corvi terminal in its `subagent` tool (see [agent tools](install.md#agent-tools)), with the same
operations under the same names. The change's dashboard also carries a **Subagents** card listing
the change's sessions — open a closed one, close a live one, continue an interrupted turn — and a
live subagent is an ordinary terminal window you can watch and type into. Bare `corvi subagent`
prints its own usage with the delegation recipe; the tool's description carries the same recipe.
A change's workflow can keep its agent to Corvi's subagents, to its harness's own, or to none
([workflows](changes.md#subagents)).

Claude Code and agy have no way for a plugin to submit a turn, so Corvi delivers their messages
itself, and the harness's `Stop` hook relays each settled reply. The message a subagent starts on
goes on the command line (`claude -- <message>`, `agy -i <message>`). Later ones are typed into
its window: the input line is cleared first (anything half-typed there is lost), and the message
goes in as one paste, so its lines, `/` and `@` stay text. A message is typed only while the subagent is not working; one sent during a turn waits for
that turn to settle, and one sent to a window that has only just opened waits until it is two
seconds old. Nothing is typed into a pane that waits on a prompt of its own (Claude Code's
permission prompt): the message's return would answer the prompt, so the message waits until the
pane is back at its own input. Only one message is ever in flight, and a sent message does not end the turn in
flight (as it does for pi and opencode, which take it in as the turn goes on): the hook cannot
name the message its reply answers, so the server attributes the reply to the message in flight,
and `await --turn` and `result --turn` work as for any subagent. A message held back because
the subagent was working goes in as soon as it reports waiting. A turn whose window closed or
died is interrupted, and reopening the window does not redeliver it: **Continue** (or any
`send`) takes its place. A Claude Code subagent's session is pinned to a UUID made from the change
and the subagent: a start resumes it (`--resume`), or makes it when there is none yet
(`--session-id`), so a reopen resumes the conversation it had, and one after a `/clear` in the
window goes back to it. agy cannot be given a conversation id, so an agy subagent runs `agy
--continue` in its own directory: the first start begins its conversation, and a reopen resumes
it. agy's plugin has to be installed
([terminals](terminals.md#agent-status-and-the-reporter-protocol)): without it, a typed message is
still answered, but the reply never reaches Corvi. Claude Code's comes with every Corvi pane.

An opencode subagent's session is pinned to an id made from the change and the subagent. Every
start first makes that session, with the subagent's label and model, and then opens it; one that
exists is left as it is, so a reopen resumes the conversation on the model it was made with. A turn
settles when its run ended and nothing it started in the background is left. One that fails is
relayed as `(the turn failed: <error>)`, and one that ends without text as `(the run ended without
a reply)`. A message opencode does not take, or a turn Corvi lost track of, is answered with a line
that says so.

A Claude Code subagent settles a turn only when it has nothing running: a `Stop` that leaves work
in the background (a shell, a monitor) wakes it again later, and that turn's last stop is the reply.
A turn that fails (an API error) is relayed as `(the turn failed: <error>)`, so the orchestrator is
not left waiting. Claude Code runs no hook when you interrupt a turn with Esc, so an interrupted
turn never settles and the subagent keeps reading working; messages sent after it wait. Close the
subagent's window, then **Continue** (or `send`): the interrupted turn belongs to a window that is
gone, so the new message takes its place, and the window is reopened to start on it. Claude Code asks whether you trust the subagent's directory unless it, or a folder
above it such as the change's, is already trusted; answer it in the window, and the message it
started on goes in after. A permission
prompt blocks the turn as in any Claude Code window: the subagent reads waiting, and its turn
settles once you answer and it finishes.

## Profiles

A profile is a template for a subagent: the harness profile it runs in, the model and effort, and
the initial prompt.
Profiles are `.subagent.md` files, edited in the Configuration view (see
[configuration](configuration.md#subagent-profiles)). Corvi ships a `reviewer`, turned off: copy it
to the workspace and switch the copy on, or write your own, before an agent can run it. `corvi subagent profile list` (the `setup` tool's `subagent.profile.list`) shows what this change can run — the keys `create` accepts,
`workspace:reviewer` and the rest, with the files that did not parse and why. A
repository's profiles are its checkout's own, anywhere under `<checkout>/.corvi/`.

A profile with `enabled: false` in its frontmatter is turned off: it stays in the Configuration
view (dimmed, with **Turn on** in its menu) but is not offered — `subagent profile list` leaves it
out and `subagent create` refuses it. It still hides the same path in less specific places, so
turning off a workspace's copy of `reviewer` does not bring the built-in back
([turning a file off](configuration.md#turning-a-file-off)).

`subagent create` takes a profile's key (`workspace:reviewer`), its path, or its bare name
(`reviewer`) when one profile has that name in the first place that has any. The same name in two
repositories is two profiles: a bare name that fits several is refused with their keys. A name that fits nothing is refused with the keys the change is
offered.

## Creating and talking to a subagent

```sh
corvi subagent create reviewer --prompt "Review the plan and the diff"
corvi subagent list
corvi subagent await <id>                    # until the latest turn is settled
corvi subagent result <id>                   # its reply; an attributed reply names the turn it answers
corvi subagent send <id> "Now look at the tests"   # or --prompt "…", as create spells it
# prints: sent to <id> (message n); await its reply with corvi subagent await <id> --turn n
corvi subagent await <id> --turn <n>         # until turn n is settled
corvi subagent result <id> --turn <n>        # the reply that answers turn n
corvi subagent open <id>                     # recreate the window; starts only on a waiting message
corvi subagent close <id>                    # presence only; the conversation stays
```

`create` binds three things on purpose: it writes the record, opens the window, and sends the
first message. That message is the profile body rendered with the change facts and the task: the
task fills `{prompt}`, or is appended under `## Task`; with no task, `{prompt}` becomes "Please
await your initial instructions." (a body-less profile, that text alone) — create always sends a
first message. After that, **opening the session and starting work are separate acts**: `open`
recreates the window and resumes the harness session for you to read and type into, and starts no
turn of its own — only a message already waiting for the subagent goes in. A message sent to a
subagent whose window is gone reopens it the same way.

The subagent behaves as if it were talking to an ordinary user. There is no `ask`/`done` protocol:
a turn is just the subagent's reply, and deciding whether it is a question or a result is the
orchestrator's job. `create` and `send` print the number of the message they appended —
`created <id> (message 1)`, `sent to <id> (message n)` — followed by the await call for that
number, and you await the number the send printed. (The reply itself is a later, higher-numbered message, so the send's `n` is the inbound
turn to use; never a reply's number.)

`await <id>` answers only when the latest inbound turn is settled: its reply is parked, or the
subagent is idle with nothing of yours to deliver. An earlier reply no longer answers it while
newer work of yours is pending or in flight; the queued work is delivered when the subagent is
free, and a reply that answers an earlier turn stays parked for `result <id> --turn <n>`. That
tighter default is the behavior change turn identity was added for.

`await <id> --turn <n>` waits for one named subagent's turn n instead, and returns an earlier
already-parked reply even while newer work continues. It cannot be combined with several ids or
`--all`. Every await answers per target: `ready <id> (replied turn <t>, reply <r>)`, or
`ready <id> (replied reply <r>)` for an unattributed legacy reply; `ready <id> (idle)`;
`lost <id>` with `(turn <t>)` when one is known — a message no window will deliver, which `open`
(or the next `send`) delivers; `interrupted <id> (turn <t>)`; `failed <id> (turn <t>, reply <r>):
<reason>` for a turn that gave no answer; or `timeout` at
the horizon. It takes several ids — `--any` (the default) answers for the first target that
settles, `--all` waits for every one and orders the aggregate `lost` > `interrupted` > `failed` > `ready`.

A turn **fails** when its harness ends it on an error instead of an answer: a usage limit, an API
error, a model that is gone. It is settled, so nothing waits for it, but it is not a reply: `await`
answers `failed` (exit 5) with the harness's own line, reset time included when it gives one, and
`list`, `show`, `result` and the dashboard's card say so too. Use another profile, or send again once
the cause is gone. Claude Code goes on by itself when its usage limit resets: while its pane then
works, an `await` for that turn waits again, and the answer takes the failure's place.

```text
failed reviewer (turn 1, reply 2): You've hit your 5-hour limit · resets 11:40pm (Europe/Amsterdam) — the turn gave no answer
```

An await waits as long as `--wait-seconds` (the tool's `waitSeconds`) says: five minutes on the
command line when not given, which fits a foreground shell; 30 minutes as a tool, which every
harness's MCP timeout is registered above; 30 minutes at most. When the time is up with nothing
settled it answers `timeout` (exit 6): how long it waited, the call that goes on waiting, as it
was asked (and, when the wait was short of 30 minutes, the parameter that waits longer), and how each
subagent stands with how long ago its turn was sent, so the orchestrator checks in and awaits
again:

```text
timeout after 5m: nothing settled. Call corvi subagent await reviewer --turn 3 again to keep waiting (--wait-seconds sets how long, up to 1800; run it in a background shell when that is longer than your shell allows).
reviewer: working on turn 3 (sent 2026-12-05T21:03:12.000Z, 12m ago)
```

A server that cannot be reached for a moment (a restart, a busy machine) does not end the wait: the
await asks again every few seconds until its time is up, and looks for the server again each time: an
app that restarted is on another port. (An address you named with `--server` or `CORVI_URL` is kept.)
Only a server still out of reach at the end ends it, with exit 3 and a line saying so — the subagents may still be working, so await again
once the server answers. As a tool it reads `… could not reach the server`, never `was refused`.

Read await's exit code from await itself: in a pipe (`corvi subagent await … | tail -1`) the shell
reports the last command's, so a timeout reads as 0, and its first line, the one that says `timeout`,
is cut.

A reviewer still working after half an hour is normal, not a reason to spawn another. A wait of 0
answers at once: a check-in without waiting. Where the harness runs a shell in the background and
wakes the agent when it exits (Claude Code), `corvi subagent await <id> --turn <n> --wait-seconds
1800` can run there while the agent goes on with other work; a foreground shell is cut off long
before that (Claude Code's after 600 seconds). A client may likewise move a long `await` tool call
to the background and hand the agent its answer later (Claude Code does after about two minutes):
that await is still running, and the agent should not issue it again. A long wait is several requests to
the server, each parked at most four minutes, so no single request outlives the HTTP client's
own limits. With no subagents at all it answers `timeout: no subagents to wait for` at once. `--all`
pays for that completeness: on `timeout` its already-settled siblings are discarded, so re-issue
the await (a settled target answers again at once) or await each id separately for partial
progress.

`result <id>` is the latest reply; `result <id> --turn <n>` the reply that answers turn n. An
attributed reply prints its identity — `reply 4 (answers turn 3)` — so an orchestrator can check a
reply is the one it is waiting for; a reply written before `in_reply_to` existed prints bare
`reply 4`, with no turn to name. `await` and `result` are read-only: they never acknowledge or
consume a reply, and repeated calls return the same answer.

A turn whose pane has said it is waiting for more than a minute, with no reply recorded, looks
overdue. A `timeout` and a `result` with no reply then name it: `<id>: turn <n> has been waiting
since <time> with no recorded reply`. Most often the agent finished and its reply has not reached
Corvi yet; it can also be asking a question. Read its pane (`subagent screen <id>`) before you spawn
another. The agents'
own plugins keep a reply Corvi did not take and send it again once Corvi answers, so a briefly
unreachable app does not lose it.

A turn whose pane says it waits on a prompt of its own (Claude Code's permission prompt) is named
at once, and as what it is: `<id>: turn <n> is blocked on a prompt in its pane since <time>`.
Nothing is lost; the turn goes on once the prompt is answered in the pane. The line names the `screen`
call that shows the prompt.

An `interrupted` subagent says how its window ended while the terminal host still knows:
`interrupted <id> (turn <n>): its window ended at <time> (exit code 1)`, also in `show`, and names the
`screen` call for its last screen, which Corvi keeps until it restarts. The host
keeps the last ended sessions, and none across its own restart, so after a reboot the line is the
bare `interrupted <id> (turn <n>)`.

`show` and the per-subagent lines of a `timeout` also say what the subagent's pane last reported
about itself, when it has reported anything: `its pane reported working 3m ago: <its message>`. A
working agent reports every few seconds, so a recent report means it is alive and busy; a
subagent that is `working` with no such line has stopped reporting.

`subagent screen <id>` prints what the pane shows as text, with `--lines <n>` for the scrollback above
it: a question it asks, a prompt it is stuck on, or the error a crashed one ended with. It only reads.
After its window ended it prints the last screen, while Corvi still has it
([reading a pane](terminals.md#reading-a-pane-as-text)).

A turn whose pane has reported nothing at all for two minutes since the turn was sent is
*silent*: `<id>: turn <n> was sent at <time> and its agent has reported nothing since`. The agent
most likely runs without Corvi's extension, so its reply will never arrive. When Corvi can tell why
(agy's or opencode's plugin link is missing or points at a removed checkout), the line names it and
the command that fixes it. Statuses live in the server's memory, so after a restart the two minutes
count from when the server started.

A turn whose pane did report `working` on it, and then nothing for two minutes, is *quiet*, not
silent: `<id>: turn <n> reported working until <time> and has reported nothing since`. Its reporter
works; the agent may be busy in one long call, or its reports stopped reaching the server (one that
was out of reach for a while). Read its pane before spawning another.

agy and opencode load Corvi's plugin from a link in their own plugin folder (see
[terminals](terminals.md)). Creating or reopening an agy or opencode subagent is refused while that
link is missing, dangling or incomplete, with the link, where it points, and the
`bun run extension:install:<agent>` that fixes it — rather than a subagent whose turns never settle.
Starting any subagent is likewise refused when its program (`pi`, `claude`, `agy` or `opencode`) is
not on the PATH its pane gets — the PATH Corvi was started with, plus Corvi's own CLI — naming the
PATH it searched, rather than a window that ends at once and a subagent reported lost.

When you delegate, await the turn you sent instead of polling `show`/`result` with sleeps; keep one
outstanding request per subagent where practical; and check the `(answers turn n)` identity on a
result before treating it as the answer to the request you meant. A reply with no
`(answers turn n)` is unattributed, so prefer `--turn` retrieval for such histories.

## Files

Each subagent is one directory under the change:

```text
<change>/subagents/<id>/
  session.json            # the record and the system log; server-owned
  001-orchestrator.md     # the initial task
  002-subagent.md         # its reply
  003-orchestrator.md     # the next message
```

Every message is a file with a number and a role, so the conversation is part of the change's
record and travels into the archive with it. The server is the only writer.

## Later, unchanged (interruption, reboot)

A subagent lives until you close it, the machine reboots, or the change is completed or cancelled.
After a reboot (or a restart of the terminal host), the session is gone but everything else is on
disk: the subagent reads as **detached**, and one with a turn in flight reads as **interrupted**.
`open` recreates the window and resumes the harness session, and starts only on a message still
waiting for it. A message sent to a detached subagent — **Continue** on the dashboard's subagent
card, or `corvi subagent send` — reopens its window the same way and is delivered there; for an
interrupted subagent that message takes the place of the lost turn. An `await` on a detached
subagent with a message still undelivered answers `lost` at once instead of waiting out its time.
Nothing else restarts a subagent behind your back.

While the terminal host cannot be read, a subagent's window is **unknown** rather than detached: a
turn in flight is not called interrupted, an `await` settles only on a reply already on disk, and
`open` is refused with the host's reason instead of starting a second window.

## The relay

Corvi's extension inside the harness is what carries the conversation. It parks on
`corvi subagent next`, submits an inbound message as a genuine user turn through the harness's own
API, and relays the settled reply back with `corvi subagent turn`. A settled subagent turn does
not raise a user notification; it waits for the orchestrator, which sees it through `corvi
subagent await` and the dashboard's subagent card. The extension is a thin shim: all protocol logic lives in
the CLI and server, and everything is driven through the CLI, so a harness without the extension
still works as a plain terminal — it just cannot reply.
