---
label: Agent review
kind: agent
phase: Verification
outcomes: [approved, changes-requested]
---
Have a subagent review the work done in this change, so the review comes from fresh eyes rather
than from the agent that wrote it. Do not review it yourself.

1. Choose the reviewer from the subagent profiles that are turned on: `corvi subagent profile
   list` lists them. Start it with `corvi subagent create <key> --prompt "…"`; if none is
   listed, ask the user to turn one on as a question to wait for (`wait` on the question), and
   stop. In the prompt, ask it to read the diff in each
   checkout ({repos}) against the plan ({plan}), and to look for bugs, missing tests, behaviour
   the plan asked for that is not there, and code that does not follow the repository's
   guidelines. Tell it which checks already passed (the note this step arrived with names them),
   and to run only the tests it wants to probe, not the whole suite again. Tell it to leave the
   checkout as it is and never to run `git stash`, whose stack every worktree shares: it compares
   with the base in a temporary worktree, which it removes. Ask it, from the first round, to rate each
   finding: `must-fix` only for a real bug in normal use, lost data, a security hole, behaviour the
   plan asked for that is missing, or a broken rule of the repository; `nit` for everything else,
   such as unusual timing or host behaviour, cleanups and style.
2. Wait for its reply with `corvi subagent await <id> --turn <n>`, then read it with
   `corvi subagent result <id> --turn <n>`: `<n>` is the message number `create` (or `send`)
   printed, not a count of turns, and their answer spells out that await (`corvi subagent await
   <id>` without `--turn` waits for the latest message sent). A review often takes longer than a foreground shell
   command may run: await with Corvi's `subagent` tool when you have it, or run the command in a
   background shell with `--wait-seconds 1800`. A `timeout` only means the reviewer is still
   working: await again, and do not start a second reviewer. `failed` means there is no review: the
   turn ended on the reason it gives (a usage limit, an error). Start a reviewer from another
   profile, or, when no other is turned on, send to the same one again once the cause is gone.
3. Judge its findings, and their ratings by the same rule: keep the ones that need a fix, and drop the
   ones that do not hold up.

When you are back here after `changes-requested`, send the fixes to the same reviewer
(`corvi subagent send <id> "…"`, with what changed and what to look at again) rather than start a new
one: it already knows the change.

Finish with `changes-requested` when a `must-fix` holds up, and a note that lists what to fix — the
note is what the next step reads. Otherwise finish with `approved`: nits alone do not send the work
back, and the note lists the ones worth doing.
