# @corvi/server-blood

## Owns

Corvi's server in Blood, which is being written beside the one in `apps/server` and will replace it. Until then nothing
of an installed Corvi runs from here but `speech`.

- `server/` (`corvi_server`): the program. `routes.blood` has every address and who answers it, `main.blood` starts and
  stops it and has the state that all threads share (`Shop`), `record.blood` lets others find it.
- `base/` (`corvi_base`): what every subject uses: the folders (`Places`), files, the log, JSON of any shape, why
  something is refused (`Refusal`, a status of HTTP each) and what clients are told by themselves (`News`).
- `settings/`: the config file, what is in effect for a workspace (`Scope`), and the rules of a save. Everything that
  changes the file does it through `Settings.edit`, one after another.
- `event-log/`: what happened, by day, and the notices of it. `migrations/`: what an earlier Corvi left, converted once.
- `trackers/` (`corvi_trackers`): GitHub (`.github`, with its issues), Jira (`.jira`) and Azure DevOps (`.azure`): their
  cards, the issue of a change, merging and deploying. `Linked` is what completing and cancelling a change ask of them.
- `terminals/` (`corvi_terminals`): the windows of changes and projects. `Lead` finds and starts the terminal host
  (`packages/terminal-host`) and asks it things, over one connection; `Board` has the windows and what agents said;
  `Wall` has the screens, each kept up to date by a thread with a connection of its own. `Office` is these together,
  and `Terminals` the service that the rest uses. Their locks are taken in the order board, lead, wall.
- `calls/` (`corvi_calls`): requests to other computers (`Calls`), and what others answered a moment ago (`Answers`):
  one question of several askers is asked once, and a failure keeps the last good answer.
- `../api` (`corvi_api`): the shapes that the server and its clients share.
- `trials/`: proofs of what the server will stand on, each a program or a test: `fields` (a value deep in YAML changed, all else as written), `remote` (TLS by libcurl) and `serving` (requests, events and WebSockets of many at once).
  A trial goes when the server has the same in use and under test.
- `tls/`: TLS to other computers. The system's libcurl makes the connection and checks the certificate
  (`Connection`); over it goes Blood's own HTTP (`Live`, with `http.HttpStream.open_tls`) or `http.WsClient`.
- `web/` (`corvi_web`): HTTP and WebSockets, knowing nothing of Corvi. A `Door` gives each connection a thread
  (`receive`), so what answers may wait; a `Postbox` is how another thread sends to a connection or ends it.
- `speech/`: `whisper-stream`, which `bun run voice:setup` builds (`src/speech.ts`) and `apps/server/src/voice` starts.
  `dictation.blood` is all of it that needs no whisper.cpp.

The Blood workspace is `apps/workspace.blood`, with the window's packages: only packages of one workspace share code.

## Invariants

- A trap (an index out of range, an overflow, a slice through a character) ends the whole server. Check what comes
  from outside before it is an index or in a sum.
- A type that threads share is a plain `struct`: a `linear struct` cannot be shared.
- A subject is a package with a service. Its layer holds shared state (a struct with `share` and `release`), made in
  `Shop` and provided on the thread of each connection (`attend`).
- A file with things this Corvi does not know is read and written as `std.json.Value`, so that it keeps them.
- The local port answers to this computer's own names only, and nothing of another website (`is_same_site`).
- A thread that provides layers with state, as that of a request does, cannot start others. What needs a thread is
  handed to one that `main` started, as `Wall.hire` is.
- The terminal host outlives the server and is never replaced while it lives: every terminal would end. A host that
  cannot be reached is an error, not an empty list, or the windows' names and order would be lost.
- A layer over C (`corvi_tls.Live`) is provided in `main`; the rest asks for the service.
- Until it replaces the other server, start it only with folders of its own (`HOME`, `CORVI_CONFIG`, `XDG_STATE_HOME`):
  two servers must not write the same files.

- `gh` and `az` are only run in `corvi_trackers`, with the environment of a workspace. What is remembered has the
  workspace, or the site it was asked of, in its key: two workspaces get different answers to one question.
- A deploy is decided on what Azure DevOps says at that moment, never on an answer that was remembered.

## Verification

`tests/server` is what it has to do, for any server. To see how far this one is:

```sh
bun apps/server-blood/src/build.ts --program corvi_server.main /tmp/corvi-server
CORVI_SUITE_SERVER=/tmp/corvi-server bun run test:unit tests/server/test/settings.test.ts
```

`test/server.test.ts` has what is this server's own: whom it answers, what it survives, how it starts and stops.

`test/trials.test.ts` runs `bun apps/server-blood/src/build.ts --test` (types, lints and the tests in Blood) and uses
the trials. `bun apps/server-blood/src/speech-check.ts <model>` has whisper.cpp hear a real recording, which CI does
on Linux and macOS.
