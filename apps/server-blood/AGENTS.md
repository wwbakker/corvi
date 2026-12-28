# @corvi/server-blood

## Owns

Corvi's server in Blood, which is being written beside the one in `apps/server` and will replace it. Until then nothing
of an installed Corvi runs from here but `speech`.

- `trials/`: proofs of what the server will stand on, each a program or a test: `screen` (a terminal's screen drawn
  again, by Blood's `vt`), `fields` (a value deep in YAML changed, all else as written), `remote` (TLS by libcurl) and `serving` (requests, events and WebSockets of many at once).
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
- A layer over C (`corvi_tls.Live`) is provided in `main`; the rest asks for the service.
- Nothing here writes into the folders of an installed Corvi.

## Verification

`test/trials.test.ts` runs `bun apps/server-blood/src/build.ts --test` (types, lints and the tests in Blood) and uses
the trials. `bun apps/server-blood/src/speech-check.ts <model>` has whisper.cpp hear a real recording, which CI does
on Linux and macOS.
