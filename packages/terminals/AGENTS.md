# @corvi/terminals

## Owns

The terminal, below the idea of a window: the vocabulary shared by the server and the page, the
terminal host process that owns the ptys, and the session bridge a page's socket drives.

- `./model`: the platform word, the CSI-u sequences a terminal cannot encode by itself, the
  command option names a kept/finished window carries, and the `CommandFailure`/`NewWindowOptions`
  types the delivery path shares. No imports.
- `./presenter`: `commandWindowPresenter`, which reads the command option names and says what a
  run window is (finished, wanting you). Pure, over `@corvi/contracts`' presenter types.
- `./protocol`: the host's wire protocol.
- `src/node/host/`: the host process (`main.ts`, run under Node by path; Bun never delivers pty
  output). Everything it imports is its identity: `hostBuildId` hashes `host/main.ts`'s import
  closure, so keep the server's side out of what the host imports.
- `./node/host-client`, `./node/host-identity`: the server's end of the host socket (start or
  adopt, drive) and what a host is.
- `./node/host-connection`, `./node/session`, `./node/screen`, `./node/snapshots`,
  `./node/terminal-socket`, `./node/hub-stats`: the session bridge. One host connection per state
  directory, a headless screen per session fed from the host, persisted on a cadence, and served to
  a page as a snapshot and then the live bytes, or to any other reader as text (`readScreen`), which
  also answers for a session that ended recently.

## Does not own

Windows, changes and agents. The window registry, which session a page means, whether a window
keeps its screen after its session ends, agent status and presentation, script and prompt delivery and the
routes stay in the application (`apps/server/src/terminals`). The bridge takes those answers as
arguments (`openSession(sessionId, size, keptOpen)`, with `keptOpen` already bound to the
session), so it never imports them and never knows who owns a session.

## Dependencies

`@corvi/contracts` (the presenter and raw-window types) and `@corvi/configuration` (the state
directory). `node-pty` for the host; `@xterm/headless` and `@xterm/addon-serialize` for the server
screens. Node built-ins only under `src/node/`.

## Verification

`bun run typecheck`, `bun run lint`, `bun run boundaries`, and `bun test` in this directory: the
host and hub tests run a real host under Node, in their own temp state directory.
