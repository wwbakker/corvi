# The server's suite

Tests of a Corvi server from the outside: a real process, asked over HTTP, its event stream, its
WebSockets, the `corvi` command and MCP, and looked at through the files it leaves.

- Import nothing of the server but how it is built (`src/under-test.ts`): write out what is expected. `api` holds
  every answer, and every request that was taken, to `apps/api/shapes.json`: a new address needs its shape there.
- It tests the server as this checkout builds it, or the program that `CORVI_SUITE_PROGRAM` names (`src/under-test.ts`).
- Start one server a file with `suite(label)`, and ask it through `api`: that is what counts which
  routes the suite reaches. `bun tests/server/src/coverage.ts` runs the suite and names the routes that
  nothing asked for.
- A server that ends without being asked fails its file after the last test, with its exit code and its output: end one
  with `stop`.
- A test says what a client depends on. The exact wording of an error is only checked where a client
  or an agent acts on it; its status always is.
- A program the server calls (`gh`, `az`, `acli`, an agent) is a script the test puts on its PATH
  (`src/programs.ts`), never the real one: those that act with the user's account, start an agent or
  change the computer are kept off it (`src/isolation.ts`). Add a program there before a test meets it.
- `test/operations.test.ts` runs every operation of `corvi` and fails when one is missing. The help and
  the descriptions of the tools are in `expected/`: agents learn Corvi from them, so a change is looked at.
  `CORVI_SUITE_WRITE=1` writes them anew.
