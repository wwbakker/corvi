# @corvi/terminal-host

## Owns

The process that owns the ptys and outlives the server, and its wire protocol. It knows session ids, never windows, changes or agents.

- `host/`: the host, a [Blood](../../docs/principles/decisions/terminal-host-in-blood.decision.md) package.
  `host.blood` is the loop and the sessions; `request`, `osc`, `jobs` and `ring` are rules without I/O, each
  with its `*_tests.blood`. What is in it is its identity: `hostBuildId` hashes all but the tests.
- `src/node/build.ts`: `bun run build:host` puts the program in `out/<build id>/`, and `bun run test:host`
  runs its checks, lints and tests. `@corvi/blood` gets the compiler.
- `@corvi/terminal-host/protocol`: the wire protocol's types. The host has its own reading of them (`request.blood`,
  `session.blood`): change both.
- `@corvi/terminal-host/node/host-client`, `@corvi/terminal-host/node/host-identity`: a client of the socket for tests and
  sandboxes (start or adopt, drive), and what a host is. The server has its own (`apps/server/terminals/src/lead.blood`).

## Does not own

Screens, and everything above a session: windows, agent status, delivery (`apps/server/terminals`).

## Invariants

- No dependency on another workspace package, but for `@corvi/blood`, which only the build uses.
- A trap (an index out of range, an overflow, a slice through a character) ends the host and every shell in
  it. Check what a client or a program says before it is an index or in a sum.
- The loop never blocks: input waits in a queue per session, output in one per client, and what takes time
  gets a thread.
- A host that differs from the one a server would start is reported, never replaced
  ([terminal host](../../docs/principles/decisions/terminal-host.decision.md)).
- A running host may be older than the server. `HOST_ENTRIES` keeps every path one was ever started
  from, and `HostClient.open` still sends what a protocol 1 host reads.
- A `session.open` whose environment cannot be read is refused, never run with the host's own.

## Verification

`test/host.test.ts` runs real hosts, each in its own temp state directory; `test/host-code.test.ts` runs
`bun run test:host`. A host's own messages are in `<socket>.log`. For Blood itself: `blood guide`, and
`blood show <name>` for the standard library.
