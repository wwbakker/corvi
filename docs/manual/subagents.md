# Subagents

A **subagent** is a visible, persistent agent session that belongs to a change — a conversation,
not a job. An orchestrating agent (or you) delegates work to it, reads its replies, and continues
the conversation. It is a normal terminal window running pi, opencode, Claude Code or agy (the
Antigravity CLI), so you can watch it and type into it; the difference is that Corvi knows it as a
named participant in the change.

You drive one with `corvi subagent …`, and an agent in a Corvi terminal with its `subagent` tool
([agent tools](install.md#agent-tools)), with the same operations. Bare `corvi subagent` prints the usage
and the delegation recipe. The dashboard's **Subagents** card lists a change's subagents. A workflow can
keep its agent to Corvi's subagents, to its harness's own, or to none
([workflows](changes.md#subagents)).

## Per harness

A reopen resumes the same conversation on every harness. They differ in how a message arrives:

- **pi and opencode** take a message in while a turn goes on. opencode keeps the model the session was
  made with.
- **Claude Code and agy** have no way for a plugin to submit a turn, so Corvi types each message into the
  window. Anything half-typed there is lost. Corvi types only while the subagent is not working and no
  prompt of its own (Claude Code's permission prompt) is open; until then the message waits. One message is in flight
  at a time.
- **agy and opencode** need their plugin installed
  ([terminals](terminals.md#installing-the-reporters)). Without it a reply never reaches Corvi, so
  creating or reopening one is refused, with the command that fixes it.

On Claude Code, agy and opencode a turn settles only when nothing it started in the background is left; on
pi it settles when pi says its agent has. For Claude Code, also:

- An interrupt with Esc runs no hook, so the turn never settles and later messages wait. Close the window,
  then **Continue** (or `send`): the new message takes the interrupted turn's place.
- It asks whether you trust the subagent's directory unless that, or a folder above it, is already
  trusted ([trusted folders](terminals.md#trusted-folders)). Answer in the window, and the message goes
  in after.

## Profiles

A [subagent profile](configuration.md#subagent-profiles) says which harness profile, model and effort a
subagent runs on, and its initial prompt. Corvi ships a `reviewer`, turned off: copy it to the workspace
and switch the copy on, or write your own, before an agent can run it. `corvi subagent profile list`
shows what this change can run, and the files that did not parse and why.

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

`create` writes the record, opens the window and sends the first message: the profile's body with the
task in `{prompt}`, or appended under `## Task`. `open` recreates a window and resumes the conversation
without starting a turn; only a message already waiting goes in. A message sent to a subagent whose window
is gone reopens it the same way. Starting any subagent is refused when its program is not on the `PATH`
its pane gets.

When the [worker pool](configuration.md#worker-pools) it would run in is full, `create`, `open` and a `send`
that reopens a window answer **queued**, with the pool and the place in its queue. The subagent starts by
itself when there is room, with the messages sent meanwhile. Await it as usual: a queued turn is not
lost, and a `timeout` says it is still queued. The dashboard marks it **queued**, and its **Open** starts it
at once.

There is no `ask`/`done` protocol: a turn is just the subagent's reply, and deciding whether it is a
question or a result is the orchestrator's job. `create` and `send` print the number of the message they
sent (`created <id> (message 1)`, `sent to <id> (message n)`): await that number. The reply has a later number of its own.

### Awaiting

`await <id>` waits until the latest turn is settled, `await <id> --turn <n>` until turn n is, even while
newer work continues. `--turn` takes one subagent. With several ids, `--any` (the default) answers for the
first that settles and `--all` waits for every one. Each target gets one line:

| Answer | Meaning | Exit |
| --- | --- | --- |
| `ready` | It replied, or is idle with nothing of yours to deliver | 0 |
| `lost` | A message no window will deliver; `open` or the next `send` delivers it | 5 |
| `interrupted` | Its window ended during the turn. The line says when and with what exit code while the terminal host still knows | 5 |
| `failed` | The harness ended the turn on an error (a usage limit, an API error, a model that is gone), given as the reason | 5 |
| `timeout` | The time is up with nothing settled | 6 |

With `--all` the worst answer decides: `lost`, then `interrupted`, `failed`, `ready`. On a `timeout` its
settled siblings are not reported; await again, or await each id separately.

After a `failed`, use another profile, or send again once the cause is gone. Claude Code goes on by itself
when its usage limit resets; an `await` for that turn then waits again, and the answer takes the
failure's place.

**How long.** `--wait-seconds` (the tool's `waitSeconds`) sets it: five minutes by default on the command
line, 30 minutes as a tool, 30 minutes at most; 0 answers at once. A `timeout` names the call that goes on
waiting and how each subagent stands. A reviewer still working after half an hour is normal, not a reason
to spawn another. Where the harness runs a shell in the background and wakes the agent when it exits
(Claude Code), `corvi subagent await <id> --turn <n> --wait-seconds 1800` can run there; a foreground shell
is cut off sooner. A client may move a long `await` tool call to the background itself: it is still
running, so do not issue it again.

A server that is out of reach for a moment does not end the wait: the await looks for it again, also on
another port after a restart, unless you named an address with `--server` or `CORVI_URL`. Only one still out of reach at the end
does, with exit 3: the subagents may still be working, so await again once it answers.

Read the exit code from `await` itself: in a pipe (`corvi subagent await … | tail -1`) the shell reports
the last command's, so a timeout reads as 0.

### Reading the answer

`result <id>` is the latest reply, `result <id> --turn <n>` the reply that answers turn n. A reply prints
which turn it answers (`reply 4 (answers turn 3)`): check it before taking it for the answer to the
request you meant. One without `(answers turn n)` is unattributed. `await` and `result` only read, so
repeated calls return the same answer.

Await the turn you sent instead of polling with sleeps, and keep one outstanding request per subagent
where practical.

### When a turn does not settle

A `timeout`, and a `result` without a reply, say what is known about the turn:

| The line says | What it means |
| --- | --- |
| `has been waiting since <time> with no recorded reply` | The agent finished and its reply has not arrived yet (its plugin sends it again), or it is asking a question |
| `is blocked on a prompt in its pane` | A permission prompt: nothing is lost, and the turn goes on once it is answered in the pane |
| `its agent has reported nothing since` the turn was sent | The agent most likely runs without Corvi's extension, so its reply will never arrive. The line names the fix when Corvi can tell |
| `reported working until <time> and has reported nothing since` | Busy in one long call, or its reports stopped reaching the server |
| `its pane reported working 3m ago` | Alive: a working agent reports every few seconds |

Read its pane before you spawn another: `corvi subagent screen <id>` prints what it shows as text, with
`--lines <n>` for the scrollback. It only reads. After the window ended it prints the last screen, which
Corvi keeps until it restarts ([reading a pane](terminals.md#reading-a-pane-as-text)).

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

## Interruption and reboot

A subagent lives until you close it, the machine reboots, or the change is completed or cancelled. After a
reboot, or a restart of the terminal host, everything but the session is still on disk: the subagent reads
as **detached**, or as **interrupted** when a turn was in flight. `open`, **Continue** or a `send` brings
it back; for an interrupted one, the new message takes the place of the lost turn. An `await` on a
detached subagent with an undelivered message answers `lost` at once. Nothing else restarts a subagent
behind your back, except that one still **queued** starts when its pool has room.

While the terminal host cannot be read, a subagent's window is **unknown** rather than detached: a turn in
flight is not called interrupted, an `await` settles only on a reply already on disk, and `open` is refused
with the host's reason instead of starting a second window.
