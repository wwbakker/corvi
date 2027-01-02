# @corvi/server

## Owns

Corvi's server in Blood, with the `corvi` command, its MCP server for agents, and the hooks of Claude Code and Antigravity:
one program.

- `server/` (`corvi_server`): the program. `routes.blood` has every address and who answers it, `main.blood` starts and
  stops it and has the state that all threads share (`Shop`), `record.blood` lets others find it.
- `builtins/`: the texts that Corvi ships (prompts, subagents, steps, workflows, harness profiles, query scripts). `src/program.ts` writes
  them into `configuration/src/shipped.blood`, by their file names alone. They are only there to be read and copied into a
  workspace: nothing resolves to one ([why](../../docs/principles/decisions/built-ins-are-copied-in.decision.md)).
- `base/` (`corvi_base`): what every subject uses: files, the log, JSON of any shape, why
  something is refused (`Refusal`, a status of HTTP each), the body of a request as a type of `corvi_api` (`read_body`, and
  `read_edit` where `null` takes something out) and what clients are told by themselves (`News`).
- `settings/`: the config file, what is in effect for a workspace (`Scope`), and the rules of a save. Everything that
  changes the file does it through `Settings.edit`, one after another. Its secrets are in `secrets.json`, which only the
  keeper knows of: `edit` gives the two as one, and `read_file` of the config file has none
  ([why](../../docs/principles/decisions/secrets-in-a-file-apart.decision.md)).
- `event-log/`: what happened, by day, and the notices of it. `migrations/`: what an earlier Corvi left, converted once.
- `trackers/` (`corvi_trackers`): GitHub (`.github`, with its issues), Jira (`.jira`) and Azure DevOps (`.azure`): their
  cards, the issue of a change, merging and deploying. `Linked` is what completing and cancelling a change ask of them.
  `github_threads.blood` has the review threads that wait, and takes what cannot be seen out of their text. `github_checks.blood`
  says how the checks of a pull request stand, by its runs ([why](../../docs/principles/decisions/checks-by-the-server.decision.md)).
  Its rules are in `scripts/ci-watch.ts` too: change both.
- `terminals/` (`corvi_terminals`): the windows of changes and projects. `Lead` finds and starts the terminal host
  (`packages/terminal-host`) and asks it things, over one connection; `Board` has the windows and what agents said;
  `Wall` has the screens, each kept up to date by a thread with a connection of its own. `Office` is these together,
  and `Terminals` the service that the rest uses. Their locks are taken in the order board, lead, wall.
- `harnesses/` (`corvi_harnesses`): the programs that agents run in. `Scene` is whose agents they are, with the profiles
  there; `Scene.launch` makes what a program reads its settings from, `window_command` and `subagent_words` are how each
  starts, and `sessions.blood` finds what was said. What differs per harness is a `match` on its id in these files.
- `questions/`: what the agents of a change ask and what is answered, in `questions.json` in its folder; `sheet.blood` has
  the rules. An agent hears of an answer through `Bells`: a request that waits for it (`wait_for_notice`), or a turn that
  is typed into its terminal (`tell`, an errand). Review threads that the user sends go the same way, as items of the
  inbox; a notice never has a word of theirs
  ([why](../../docs/principles/decisions/words-of-others-are-quoted.decision.md)).
- `feedback/`: entries with their pictures, a file each. Everything that writes one does it through `Entries`, one after
  another. `projects.blood` finds the project that a new one is for. `convert.blood` makes a change of one, and asks workflows and agents for the rest through `Starts`. `waiting.blood`
  says how what an entry waits for stands; that is worked out at each look and not stored.
  `links.blood` says what became of an entry and where a change came from: an entry whose change is inactive is listed as open, and is `done` in its file
  ([why](../../docs/principles/decisions/inactive-is-not-now.decision.md)).
- `scripts/` (`corvi_scripts`): the scripts and prompts of a change: which it is offered, what is filled in, and in which
  terminal one runs. `setup` runs those for new checkouts.
- `change-workflow/` (`corvi_change_workflow`): the workflow of a change. `moves` has the rules, `workflow` reads and
  writes the file, `visits` tells its history as times at a step, `saving` makes templates of it, `guide` is what an agent reads. An agent that starts on a workflow
  waits in the `Lounge` until the checkouts are ready. The harnesses give it `Agents`; the terminals ask `PaneRules`.
- `subagents/` (`corvi_subagents`): agents that work for the agent of a change. `subagent.blood` is what is on disk,
  `turns.blood` and `standing.blood` the rules on it, `starting.blood` and `speaking.blood` what is done with windows and
  messages. A record is only written through `Talks`, which also wakes who waits (`next`, `await_done`).
- `orchestrator/` (`corvi_orchestrator`): picking up feedback. `tally.blood` counts who has a slot, from entries, changes
  and what agents say, and nothing of that is stored; the `Ledger` remembers starts and stops in memory only.
  `pickup.blood` starts an agent of a project on it, an ordinary one.
- `schedules/` (`corvi_schedules`): what a project starts at set times. A schedule is a record on this computer (`memory.blood`), which names
  a prompt, a script or a workflow (`targets.blood`). `timing.blood` has the times, `looking.blood` what is due and
  `running.blood` a run, in the project or in a change that is made for it. A run is claimed with a file first (`Shelf.claim`),
  because two servers can share the folder. What nobody clicks on runs only after `corvi_scripts.is_approved` with the
  text that runs, read once.
- `insights/` (`corvi_insights`): what is measured, and in `costs.blood` what the work took, where trials of benchmarks are kept apart from ordinary changes ([why](../../docs/principles/decisions/trials-are-changes.decision.md)). `looking.blood` makes records of what agents ran and what their models took, as the harnesses
  read it from their sessions, `steps.blood` of the steps of workflows, from the history that `change-workflow` keeps, and `runs.blood` of the CI and of merged pull requests, as the
  trackers ask for them. Reading more from a session than before needs another `READING`, or what is there already is never read for it. `records.blood` keeps them, a file for each kind and day, and an `id` keeps one
  that is read twice from being there twice. `forms.blood` names a command without anything in it that can be a secret: a test puts one everywhere, and
  another compares it with bash on random lines.
  `figures.blood` counts for the page, `costs.blood` adds up what the work took to one table, which the window groups and divides
  (`window/core/costs.blood`), and finds the change of a branch for it, and `queries.blood` runs the query scripts that the user approved. Who wants a look says so to
  `Looks`; the look is an errand on threads of its own.
- `history/` (`corvi_history`): the history of a workspace's records. `history.blood` copies the files it names to a folder with a
  repository of its own, where nothing is ever taken out, and commits; `backup.blood` pushes that where the workspace says
  ([why](../../docs/principles/decisions/records-have-a-history.decision.md)). The history of a project is in `projects/`.
- `command-line/` (`corvi_command`): the `corvi` command and `corvi mcp`. Each operation is written down once, in the
  table of its group, and the arguments, the help and the tools for agents are made from that.
- `hooks/` (`corvi_hooks`): what runs inside Claude Code and Antigravity. `corvi hook <agent> <event>` notes what the
  agent does in a file, and `corvi reporter`, which it starts, tells the server that in the same order. Both locks are
  the system's (`flock`), so a reporter that was killed is never taken for one that runs. Never write a file that is
  locked with `Fs.write`: it puts another file in its place.
- `calls/` (`corvi_calls`): requests to other computers (`Calls`), and what others answered a moment ago (`Answers`):
  one question of several askers is asked once, and a failure keeps the last good answer.
- `devices/`: pairing, and who a token belongs to. `tailscale/`: publishing the port for those devices. `server/src/outside.blood`
  opens and closes that port as the settings say.
- `remotes/`: other Corvis: what a client asks of one through this one (`relay`, and `bridge` for WebSockets), and whether
  each can be reached, by following its events (`following`).
- `power/`: powering off once no agent works. `updates/`: the installed app that renews itself, and the Android app;
  `app.blood` has all of their paths and commands. What builds in the checkout goes through its `Workshop`, one at a time, so
  that setting voice up is there too (`speech.blood`). `voice/`: speech for clients, by the program of `speech/`, and which
  models there are.
- `../api` (`corvi_api`): the types of the API, which the server writes its answers with and its clients read them with,
  and the words that both use for them (`leftover_size`). `../api/phone` (`corvi_phone_api`) has the ones that the phone app uses too, in the same namespace: a package that
  uses one names it as well.
- `../text` (`corvi_text`) and `../flow` (`corvi_flow`): what the window uses too, and belongs to neither. `text` reads JSON and YAML and edits
  them in place (`front_put`, `yaml_set`, `json_put`), so that the rest of a file stays as it was written, and knows nothing of Corvi. `flow` has
  a workflow (`Flow`) with its rules and its files, and how one configuration file names another (`Pointing`). Neither does I/O.
- `../places` (`corvi_places`): where the folders are (`Places`), and which servers run by the records that `server/src/record.blood` writes.
  The window uses it too, to find a server, to start one or to ask it to end.
- `trials/`: small programs that prove what the server stands on, for a new version of Blood or another system: `fields`
  (a value deep in YAML changed, all else as written), `remote` (TLS by libcurl) and `serving` (requests, events and
  WebSockets of many at once).
- `tls/`: TLS to other computers. The system's libcurl, on Windows the one that `src/libcurl.ts` builds, makes the connection and
  checks the certificate (`Connection`); over it goes Blood's own HTTP (`Live`, with `http.HttpStream.open_tls`) or `http.WsClient`.
- `web/` (`corvi_web`): HTTP and WebSockets, knowing nothing of Corvi. A `Door` gives each connection a thread
  (`receive`), so what answers may wait; a `Postbox` is how another thread sends to a connection or ends it.
- `speech/`: `whisper-stream`, which `scripts/voice-setup.ts` builds (`src/speech.ts`), for a user or for `updates/`, and `voice/` starts.
  `dictation.blood` is all of it that needs no whisper.cpp.

The Blood workspace is `apps/workspace.blood`, with the packages of the window, the phone app, the API and what is shared: only packages of one workspace share code.

## Invariants

- A trap (an index out of range, an overflow, a slice through a character) ends the whole server. Check what comes
  from outside before it is an index or in a sum.
- A type that threads share is a plain `struct`: a `linear struct` cannot be shared.
- A subject is a package with a service. Its layer holds shared state (a struct with `share` and `release`), made in
  `Shop` and provided on the thread of each connection (`attend`).
- A file with things this Corvi does not know is read and written as `std.json.Value`, so that it keeps them.
- The local port answers to this computer's own names only, and nothing of another website (`is_same_site`).
- The port for paired devices answers only pairing to who has no token of a device that was not revoked, and believes
  no header about who asks. A revoked device loses its open connections at once.
- A thread that answers a request cannot start another one. What has to go on after the answer is handed to a helper
  that has a thread from the start (`Duty` in `main.blood`).
- The terminal host outlives the server and is never replaced while it lives: every terminal would end. A host that
  cannot be reached is an error, not an empty list, or the windows' names and order would be lost.
- A layer over C (`corvi_tls.Live`) is provided in `main`; the rest asks for the service.
- Two servers must not write the same files. Start one from a checkout only with folders of its own
  (`bun run sandbox:server`).
- `gh` and `az` are only run in `corvi_trackers`, with the environment of a workspace. What is remembered has the
  workspace, or the site it was asked of, in its key: two workspaces get different answers to one question.
- A deploy is decided on what Azure DevOps says at that moment, never on an answer that was remembered.

## Verification

`tests/server` is what it has to do, seen from the outside:

```sh
bun run test tests/server
```

It is one program: `corvi serve` is the server, and anything else is a command for it.

`test/server.test.ts` has what is this server's own: whom it answers, what it survives, how it starts and stops.

`test/trials.test.ts` runs `bun apps/server/src/build.ts --test` (types and the tests in Blood) and uses
the trials. `bun apps/server/src/speech-check.ts <model>` has whisper.cpp hear a real recording, which CI does
on Linux and macOS.
