# @corvi/test-support

## Owns

The fixtures any workspace's tests share: the test temp base (short on macOS, `tmpdir()`
elsewhere), the isolated locations, the git configuration of a run and the pane variables it drops, the run token and its pid-file, token-named temp dirs, condition waits and deadlines,
the capture of `console.error`, test timeouts scaled like those deadlines, and the browser a page test drives. Test-only: no
product code imports it. Nothing here has import-time side effects, so the screenshot scripts can
import it without looking like a test run.

## Does not own

A workspace's own fixtures (the server's are `apps/server/test/helpers.ts`), and the cleaner
(`scripts/clean-test.ts`), which reads the token and pid-file back.

## Public entrypoints

- `@corvi/test-support/temp`: `testTempBase`, `testTempBaseFor`, `testRun`, `testTempDir`,
  `isRunToken`, `RUN_TOKEN_PATTERN`, `runPidPath`, `claimRunPidFile`, `pidAlive`
- `@corvi/test-support/isolation`: `isolatedEnv` (every isolated location under a root, by its
  variable), `isolateGit` (a run's git configuration, without an identity), `ISOLATED_NAMES`, `PANE_VARIABLES` (what a Corvi pane exports and a run drops),
  `withoutPaneVariables`
- `@corvi/test-support/server`: `serverEnv` (a spawned server's isolated environment), `followServerUrl` (the URL a spawned server prints, its output drained),
  `withHarnessStandIns` (a PATH with a do-nothing stand-in for each harness program it lacks, placed last; `startTestServer` uses it), `HARNESS_PROGRAMS`
- `@corvi/test-support/wait`: `budget`, `until` (throws when a wait runs out), `waitFor` (the same,
  naming what never happened), `poll` (returns the last value read for the caller to assert, and
  reports a wait that runs out on stderr),
  `writeOnceQuiet` (write to a stream once it is quiet, then wait for it to grow: a command typed at
  a shell's settled prompt)
- `@corvi/test-support/console`: `captureErrors` (what the code under test says on `console.error`, for
  the test to assert; restored by `using`)
- `@corvi/test-support/timeouts`: `scaleTestTimeouts` (the `bun:test` functions with every
  timeout scaled by `budget`; `scripts/test-timeouts.ts` installs it as a preload)
- `@corvi/test-support/browser`: `browserAvailable`, `launchBrowser`, `launchFileBrowser` (one file's browser, started
  again after a test's timeout ended it), `BrowserGoneError`, `headlessFor`, `watchPage`,
  `capturePageFailure`, `closePages`, `VIEWPORT`, `withPage`, `settleLayout`

## Verification

`bun run typecheck`, `bun run lint`, `bun run format:check`, `bun run boundaries`, `bun run test`.
