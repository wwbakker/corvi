# @corvi/terminals

## Owns

The terminal, below the idea of a window: the vocabulary shared by the server and the page, and the
session bridge a page's socket drives.

- `./model`: the platform word, the CSI-u sequences a terminal cannot encode by itself, the
  command option names a kept/finished window carries, and the `CommandFailure`/`NewWindowOptions`
  types the delivery path shares. No imports.
- `./presenter`: `commandWindowPresenter`, which reads the command option names and says what a
  run window is (finished, wanting you). Pure, over `@corvi/contracts`' presenter types.
- `./node/host-connection`, `./node/session`, `./node/screen`, `./node/snapshots`,
  `./node/terminal-socket`, `./node/hub-stats`: the session bridge. One host connection per state
  directory, a headless screen per session fed from the host, persisted on a cadence, and served to
  a page as a snapshot and then the live bytes, or to any other reader as text (`readScreen`), which
  also answers for a session that ended recently.

## Does not own

The process that owns the ptys and its protocol: `@corvi/terminal-host`.

Windows, changes and agents. The window registry, which session a page means, whether a window
keeps its screen after its session ends, agent status and presentation, script and prompt delivery and the
routes stay in the application (`apps/server/src/terminals`). The bridge takes those answers as
arguments (`openSession(sessionId, size, keptOpen)`, with `keptOpen` already bound to the
session), so it never imports them and never knows who owns a session.

## Verification

The hub tests run a real host under Node, in their own temp state directory.
