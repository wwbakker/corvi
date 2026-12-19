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

- `./temp`: the test temp base, run tokens and token-named directories
- `./isolation`: the isolated locations, a run's git configuration, and the pane variables it drops
- `./server`: a spawned server's environment, and stand-ins for harness programs the machine lacks
- `./wait`, `./timeouts`: deadlines, condition waits, and test timeouts scaled alike
- `./console`: capturing `console.error`; `./browser`: the browser a page test drives
