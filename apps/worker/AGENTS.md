# @corvi/worker

## Owns

The program that makes a machine a worker of a server on another one (`bin/corvi-worker`, run under Node by
path): `join` and `leave`, which `corvi machine` and the server's Machines page run, and `pair` and `start` alone.

- `src/main.ts`: the commands. The pairing file (`worker.json`, mode 0600) is read through
  `@corvi/workers/node/remote`, as the server of this machine does to say whom it serves.
- `src/service.ts`: the user service that keeps `start --service` running (systemd, launchd): written, started and
  removed here. One state directory is one service, by name.
- `src/worker.ts`: `startWorker`. It starts or adopts the worker process of `@corvi/workers` on a
  socket in its state directory, dials the server's `/api/workers/connect` twice (the `sessions`
  channel, which is that socket's bytes, and the `files` channel, an RPC both ways), serves a unix
  socket its sessions reach Corvi's API through, and redials with a growing wait.

- The machine's pools, for its server: the `files` channel answers `pools` from the file that every Corvi on
  the machine shares (`sharedPools.ts` in `@corvi/workers`).

## Does not own

The worker process and its protocol, the RPC framing, the file service and the archives
(`@corvi/workers`). What the server does with a worker: the registry (`@corvi/terminals`), the
connect route, placement and handover (`apps/server/src/workers`, `apps/server/src/terminals`).

## Invariants

- It depends on `@corvi/workers` and `ws` alone: it runs from source on a machine that has only a
  checkout.
- The token opens the connect path and nothing else; it is sent in a header, never in the address.
- A refusal that will not change by trying again (not paired, revoked, another protocol) ends the
  program with a message; anything else is retried. Under the service that end is a success, so it is not started
  again, and a machine that was removed takes its service and pairing away.
- It does not start without `git` and `tar`: a checkout brought here could not go back.
- The worker process outlives this program: a restart of it, like a dropped connection, loses no
  session ([worker](../../docs/principles/decisions/worker-host.decision.md)).
- Requests from the server are confined to the worker's root (`<state>/changes`)
  ([one home per checkout](../../docs/principles/decisions/one-home-per-checkout.decision.md)).

## Verification

`tests/integration/app/remoteWorker.test.ts` runs a server and this program as separate processes
over a loopback WebSocket. `tests/integration/app/addMachine.test.ts` adds one from the API and from the command
line, with a stand-in for `systemctl`. launchd is covered by neither: try it on a Mac.
