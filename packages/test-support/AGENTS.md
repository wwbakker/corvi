# @corvi/test-support

## Owns

The test temp base (short on macOS, `tmpdir()` elsewhere), the run token, and `testTempDir`.
Test-only: no product code imports it.

## Public entrypoints

- `@corvi/test-support/temp`: `testTempBase`, `testTempBaseFor`, `runToken`, `testTempDir`
- `@corvi/test-support/wait`: `budget`, `until` (reports a wait that runs out on stderr), `waitFor`
- `@corvi/test-support/browser`: the shared browser launch and page helpers

## Verification

`bun run typecheck`, `bun run lint`, `bun run format:check`, `bun run boundaries`, `bun run test`.
