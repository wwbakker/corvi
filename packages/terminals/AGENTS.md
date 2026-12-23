# @corvi/terminals

## Owns

The terminal, below the idea of a window and above the worker that holds its pty: the vocabulary
shared by the server and the page, and the session bridge a page's socket drives.

- `./model`: the platform word, the CSI-u sequences a terminal cannot encode by itself, the
  command option names a kept/finished window carries, and the `CommandFailure`/`NewWindowOptions`
  types the delivery path shares. No imports.
- `./placement`: the scheduler. A target, what the change's checkouts allow and the workers there
  are go in; a worker and a backend come out, or a refusal by name. Pure, and it never falls back.
- `./pools`: which of its machine's pools a session is in, the slots it holds there, and whether more may start.
  Pure; the server reads the sessions.
- `./container`: what a session in a container is given (mounts, variables, command), from the
  paths the application found. Pure.
- `./container-profiles`: the `.container.md` file vocabulary (parser, field docs), its discovery over
  the three sources, and which file a target's reference names. Pure; the files are read by the
  application.
- `./presenter`: `commandWindowPresenter`, which reads the command option names and says what a
  run window is (finished, wanting you). Pure, over `@corvi/contracts`' presenter types.
- `./node/workers`, `./node/session`, `./node/screen`, `./node/snapshots`,
  `./node/terminal-socket`, `./node/hub-stats`: the session bridge. A pool of
  workers (today only this machine's, one per state directory), a headless screen per session fed from the host, persisted on a cadence, and served to
  a page as a snapshot and then the live bytes, or to any other reader as text (`readScreen`), which
  also answers for a session that ended recently.

## Does not own

The worker process, its protocol and the server's client for it (`@corvi/workers`). Windows,
changes and agents. The window registry, which session a page means, whether a window
keeps its screen after its session ends, agent status and presentation, script and prompt delivery and the
routes stay in the application (`apps/server/src/terminals`). The bridge takes those answers as
arguments (`openSession(worker, sessionId, size, keptOpen)`, with `keptOpen` already bound to the
session), so it never imports them and never knows who owns a session.

## Verification

The hub tests run a real host under Node, in their own temp state directory. `test/placement.test.ts`
has a case for every refusal; `test/container.test.ts` pins that nothing of the home directory is
mounted unless it was named; `test/containerProfiles.test.ts` has a case for every reason a profile
file is not one.
