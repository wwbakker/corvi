# @corvi/test-support

## Owns

What the tests of every package share. No program of Corvi uses it, and nothing happens because it is imported.

| Entry | Has |
| --- | --- |
| `@corvi/test-support/temp` | The temporary folder of tests (a short path on macOS), the name of a run with its file, and folders that have that name |
| `@corvi/test-support/isolation` | The places a run gets instead of the user's, its git configuration, and the variables of a Corvi terminal that it drops |
| `@corvi/test-support/server` | The environment of a server under test, and stand-ins for harnesses that the computer does not have |
| `@corvi/test-support/wait`, `@corvi/test-support/timeouts` | Waiting for something, and time limits, both longer on a slow machine |
| `@corvi/test-support/shapes` | Reading `apps/api/shapes.json`, and saying where a value does not fit |
| `@corvi/test-support/console` | Taking the errors that a test expects |

## Does not own

What only one package's tests use (those of the server are in `tests/server/src`), and the cleaner (`scripts/clean-test.ts`),
which reads the name and the file of a run.
