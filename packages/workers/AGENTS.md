# @corvi/workers

## Owns

The worker: the process that owns the ptys and outlives the server, its wire protocol, and the
server's end of its socket. A worker knows session ids, never windows, changes or agents.

- `./protocol`: the wire protocol and the pure parsing of a request.
- `src/node/host/`: the worker process (`main.ts`, run under Node by path; Bun never delivers pty
  output). Everything it imports is its identity: `hostBuildId` hashes `host/main.ts`'s import
  closure, so keep the server's side out of what the host imports.
- `./node/host-client`, `./node/host-identity`: the server's end of the socket (start or adopt,
  drive) and what a host is.
- `./node`: the OSC parsers the host reads status, title and directory with.
- `src/node/host/container.ts`: the `container` backend. One container per session, run by `docker`
  or `podman` under the same pty; the worker is told the image, the mounts and the variables, and
  decides none of them. It also forwards a session's API socket to wherever a server last said the
  API is (`host.api`), and lists and removes the images it built (`images.list`, `images.remove`:
  only `corvi-environment:` tags; which of them are unused is the server's to say).
- `containers/default.container.md`: the built-in container profile, Corvi's own Containerfile as its
  body (`builtinContainerProfilesDir`), with an install line for each harness program: the server
  writes the machine's versions into its `ARG CORVI_<HARNESS>_VERSION` lines. The server reads it as a configuration file; the worker is
  only ever given a Containerfile's path.
- `./node/remote`: what a worker on another machine and its server say to each other beside the
  session protocol. `rpc.ts` is a request and answer peer over message frames, with bytes streamed
  either way; `service.ts` is what a worker answers (run a command, read and write files, pack and
  unpack an archive), confined to its root; `archive.ts` packs a checkout as git sees it.
- `HostClient.over(stream)`: the same client over any byte stream, which is how a server drives a
  worker that dialled in.

## Does not own

Screens, snapshots and the page's socket (`@corvi/terminals`), and everything above a session:
windows, placement, agent status (`apps/server/src/terminals`).

## Invariants

- No dependency on another workspace package: the host runs from source on any machine.
- A host that differs from the one a server would start is reported, never replaced
  ([terminal host](../../docs/principles/decisions/terminal-host.decision.md)).
- `container` is a backend only while a runtime answers, and a session that asks for a backend the
  worker lacks is refused, never run on another
  ([worker](../../docs/principles/decisions/worker-host.decision.md)).
- A container goes with its session and with its worker; a starting worker removes the ones an
  earlier worker on its socket left, and never reattaches
  ([container](../../docs/principles/decisions/container-is-an-environment.decision.md)).

## Verification

`test/host.test.ts` runs a real host under Node, in its own temp state directory.
`test/container.test.ts` runs one against a stand-in runtime (`@corvi/test-support/container-runtime`): a test
run never finds the machine's own (`isolateContainers`), but for its last test, which names it.
