# @corvi/terminal-host

## Owns

The process that owns the ptys and outlives the server, its wire protocol, and the server's end of its
socket. It knows session ids, never windows, changes or agents.

- `./protocol`: the wire protocol and the pure parsing of a request.
- `src/node/host/`: the host process (`main.ts`, run under Node by path; Bun never delivers pty
  output). Everything it imports is its identity: `hostBuildId` hashes `host/main.ts`'s import
  closure, so keep the server's side out of what the host imports.
- `./node/host-client`, `./node/host-identity`: the server's end of the socket (start or adopt,
  drive) and what a host is.
- `./node/env`: the environment a session starts with. `./node`: the OSC parsers the host reads
  status, title and directory with.

## Does not own

Screens, snapshots and the page's socket (`@corvi/terminals`), and everything above a session:
windows, agent status, delivery (`apps/server/src/terminals`).

## Invariants

- No dependency on another workspace package: the host runs from source by itself.
- A host that differs from the one a server would start is reported, never replaced
  ([terminal host](../../docs/principles/decisions/terminal-host.decision.md)).
- A running host may be older than the server. `HOST_ENTRIES` keeps every path one was ever started
  from, and `HostClient.open` still sends what a protocol 1 host reads.
- A `session.open` whose environment cannot be read is refused, never run with the host's own.

## Verification

`test/host.test.ts` runs a real host under Node, in its own temp state directory.
