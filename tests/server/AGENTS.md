# The server's suite

Tests of a Corvi server from the outside: a real process, asked over HTTP, its event stream, its
WebSockets, the `corvi` command and MCP, and looked at through the files it leaves. They hold what the
server in Blood has to do as the one in TypeScript does, so both run them.

- Import nothing of a server, a package it is made of, or `packages/contracts`: write out what is
  expected. `@corvi/test-support` is allowed.
- Which server is tested is a setting, read in `src/under-test.ts` only. Without one it is the one in
  TypeScript:

  ```sh
  bun run test:unit tests/server/test                            # the server in TypeScript
  CORVI_SUITE_SERVER=<program> bun run test:unit tests/server/test   # another
  ```

  `CORVI_SUITE_CLI` does the same for the `corvi` command.

- Start one server a file with `suite(label)`, and ask it through `api`: that is what counts which
  routes the suite reaches. `bun tests/server/src/coverage.ts` runs the suite and names the routes that
  nothing asked for.
- A test says what a client depends on. The exact wording of an error is only checked where a client
  or an agent acts on it; its status always is.
- A program the server calls (`gh`, `az`, `acli`, an agent) is a script the test puts on its PATH
  (`src/programs.ts`), never the real one: those that act with the user's account, start an agent or
  change the computer are kept off it (`src/isolation.ts`). Add a program there before a test meets it.
- `test/operations.test.ts` runs every operation of `corvi` and fails when one is missing. The help and
  the descriptions of the tools are in `expected/`: agents learn Corvi from them, so a change is looked at.
  `CORVI_SUITE_WRITE=1` writes them anew.
