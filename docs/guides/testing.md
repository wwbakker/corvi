# Testing and verification

## Commands

```sh
bun run typecheck
bun run lint
bun run format:check      # `bun run format` rewrites; Markdown is not formatted
bun run boundaries
bun run graph --check     # after a dependency or runtime edge changed: `bun run graph --write`
bun run principles --check
bun run test
bun run test:unit         # the non-browser files, across workers
bun run test:e2e          # every browser end-to-end file, one at a time
bun run test:e2e:headed   # the same, with a browser window you can watch
bun run test:e2e:terminal # tests/integration/e2e/terminal/ and packages/ui-terminal/test/
bun run test:e2e:rest     # every other browser end-to-end file
bun run test:offload      # the complete suite in parts, over several machines (needs offload)
```

`bun run test` is the complete suite: the unit files, then the browser files one at a time. It takes
about ten minutes, and so does `--affected` after a change to a package much of the UI needs. Both
passes run whatever the first one did. Its last line is the result (`scripts/test-run.ts: passed`, or
`FAILED (exit <code>)`), and `.test-run-result` at the repository root holds it with each pass's counts:
read that, since a pipeline's exit code is its last command's. The line there starts with the token the
run prints first. It says `running` until the run ends, `did not start` when the run stopped before its
tests, and `did not finish` when it was interrupted: a run started in the background is done when this
line says so, whatever its shell reported. The header of `scripts/test-run.ts` documents every mode, flag and exit
code.

Run tests through the wrapper. A bare `bun test` is still kept away from your own configuration,
changes and agent sessions (`scripts/test-isolation.ts`), but lacks the wrapper's cleanup; do not use
it as the final check. Unit files run with their own globals and module registry. The files of a
browser pass share one registry, and so do those of a run given file filters or only flags: use
`bun run test:unit <files>` to run several unit files isolated.

To reproduce a flake, repeat one test; a single green run says little:

```sh
bun scripts/test-run.ts e2e-terminal tests/integration/e2e/terminal/terminal.test.ts -t "the tab menu closes" --repeat=10
```

`-t` takes a regular expression: escape a `+` or a parenthesis in a name. A run that says
`matched 0 tests` has checked nothing.

`bun run boundaries` checks the graph declared in `architecture.json`: imports, declared dependencies,
deep imports, relative escapes and cycles. It also checks that only a harness's integration names it,
that paths and `@corvi/*` entrypoints named in backticks exist, and that the guides' and manual's links
name a file and a heading that exist.

## Where a test lives

With the workspace it tests, in that workspace's `test/`. A test that checks a UI package's code
belongs to that package even when it mirrors the server: the server's test pins what the server
answers, the UI's what the page makes of it. A test that needs only one package belongs there, since
it then runs only when that package or its dependencies change.

What needs the assembled application is in `tests/integration/` (`@corvi/integration-tests`): `app/`
(the CLI and MCP against a real server, several integrations at once), `scripts/`, and `e2e/` (the
browser against the real server, the terminal group in `e2e/terminal/`). A test that starts another
workspace's process, serves its build or runs its bin belongs there too. Its devDependencies name
every application and integration, so it runs on any change to them.

What any Corvi server has to do, seen from the outside, is in `tests/server/` (`@corvi/server-suite`):
HTTP, events, sockets, the `corvi` command, MCP and the files on disk. It knows nothing of how the server
is made, so the server in TypeScript and the one in Blood both run it. Its `AGENTS.md` has the rules.

Whether a file runs as a browser file is decided by what it imports, not where it sits: Playwright, a
launch helper, or the page harness.

## Page tests

A UI package tests its components in a browser on a test page of its own, without the Corvi server.
`packages/ui-terminal/test/page/` drives the real terminal host and session bridge.
`packages/ui-corvi/test/page/` has a stub terminal and a fake API:

- Call `usePageHarness(label)` once (`harness.ts`), then open a path with the answers the test needs
  on top of the defaults in `answers.ts`, which are typed against the contracts.
- Shared fakes keep state under the server's rules: `configFiles.ts`, `changes.ts`, `notes.ts`,
  `plan.ts`, `workflow.ts`.
- A handler may return a promise, which holds the request until it settles: use it to catch a read in
  flight.
- A test fails when its page asked the fake for something it had no answer to. Give a new endpoint a
  default in `answers.ts`. A test that means a failure answers it with its own `handle`.
- The page renders in React's `StrictMode`, so a read made on mount reaches the fake twice: do not
  assert an exact number.
- Playwright waits for an `aria-disabled` button to be enabled. To check that clicking one does
  nothing, use `click({ force: true })`.

Page tests serve the built bundle and refuse one that is not what the sources make
(`requireFreshWebBundle`); `bun run build:web`
fixes it, and `bun run test` builds by itself when it runs browser files.

## Running only the affected tests

`--affected` (with any mode) keeps the tests the changes need: every file that differs from the merge
base with `origin/main` (or `--affected=<ref>`), committed or not, selects its workspace and every
workspace that imports it. A pull request's CI runs the affected tests; a push to `main` runs all.

- Runtime edges do not select: they say what the running application reaches, not what a workspace's
  own tests reach.
- A changed file outside every workspace (the lockfile, `scripts/`, CI) selects everything, and so
  does a stray untracked file at the root. Prose selects nothing, nor does a script nothing names.

The selection and its reasons go to stderr.

## Testing with offload

[`offload`](https://github.com/wwbakker/offload) runs a command in a container, with this checkout's files, on
whichever of the user's machines has room. `bun run test:offload` gives it the complete suite in seven
parts. With two machines it takes less than half the time of `bun run test`.

- Its last line is the result, and its exit code too. A part whose machine was lost is named under
  `no result`, apart from what failed: it says nothing about the tests, so run it again. It does not write `.test-run-result`. Run it in the
  background, like `bun run test`.
- Each job has the files as they were when it started, so sources may be saved while it runs.
- The output of each part is in `.offload/test/`. It prints what failed.
- `offload.Dockerfile` is what the tests run in. It pins Bun, Node and what Chromium needs: change it with
  `.tool-versions` and Playwright.
- A container can run on another processor architecture than yours. When a test fails there only, run it
  where it failed: `offload run --on <machine> -- bun scripts/test-run.ts unit <file>`.
- What only macOS has is not tested by it.

For one file, or a few, run them here: starting a job costs some seconds.

## Watching a browser test

`bun run test:e2e:headed`, or `CORVI_HEADED=1` with any mode, opens the window. File filters, `-t` and
`--repeat` apply as usual. Watching is for seeing where a flake stalls; it is not verification, since
frame timing and focus differ from the headless run.

## Looking at the interface

| Command | What it captures |
| --- | --- |
| `bun run shot:fake <route> --click <selector>` | One surface against the page tests' fake, with no instance running: the quick look while iterating |
| `bun run shot [surface…] [--click <selector>]` | The surfaces of a running instance (`CORVI_URL`), with its own data |
| `bun run screens [--against <ref>] [--only <surface>]` | Every surface from this checkout and from an earlier revision, side by side: what a change moved |

Each script's header (`scripts/screens/`) documents its flags. For `shot`, start an isolated instance:

```sh
bun run sandbox:server                              # one change; prints its URL and how to stop it
bun run sandbox:server --agents working,done,input  # and a window per agent state
bun run sandbox:server --seed docs                  # and the default workspace holding docs/'s files
bun run sandbox:server --json                       # for a script: one line, {"url":"…","root":"…"}
bun run sandbox:server --stop <root>                # end it, from anywhere
```

The sandbox runs until it is stopped, in the foreground: start it in the background (with `--json`
for its URL), never in a shell with a timeout, which ends it. A server serves the page bundle it was given. After a page edit, run the `rebuild:` command the sandbox
printed; `shot` notes `stale-bundle` when the instance still serves the old page.

Use these rather than a Playwright script of your own: bun resolves `playwright` from a script's
directory, so one outside the repository cannot import it. A window that other windows cover stops
painting and then gives a stale picture: check the live DOM, or use `CORVI_HEADED=1`. No picture gates a
merge: a person reads them.

What CI does check is that every surface of the catalog still arrives on the fixture: `bun run screens
--check`, run by `tests/integration/e2e/screenCatalog.page.test.ts`. When it fails after a change to the
interface, update the entry in `scripts/screens/screen-catalog.ts`, or the fixture in
`scripts/screens/screens.ts`, in that change.

`bun run shot:manual` retakes the manual's pictures (`docs/images/`) in a sandbox of its own. Run it when
a change to the interface makes them wrong, and look at them before you commit them. The browser tests
run it, so a change that breaks it fails its own checks.

The window in Blood (`apps/desktop-blood`) has its own two, on Linux and without a screen:

```sh
bun apps/desktop-blood/src/build.ts --shots <dir>           # a picture of every screen, over made-up data
bun apps/desktop-blood/src/drive.ts --server <url> < steps  # the real window on a sandbox, used with a pointer and keys
```

Its tests press the same controls without a window, over the made-up server in `app/src/sample`: `Model.opened()` has it, and
`Model.empty()` has none, for a test that gives the answers itself. Try the real one when a change is about what has the keyboard, or about
what is under the pointer: `drive.ts` says in its header which steps it knows. CI runs them on Linux (the job `window`) and on
macOS (`test-macos`). `bun run test:unit` skips them on a computer without the desktop libraries.

Neither captures the native macOS title bar. `bun run app:run`, `app:drive` and `app:sandbox` work on
the desktop app. **Never test against the installed app.** A desktop sandbox must have its own
identity: a copied bundle with the same application identifier can address the wrong running app.

## Live agent trials

A live trial runs a real agent in a change of an isolated Corvi. `bun run sandbox:server` gives
claude and pi configuration directories inside its root (`<root>/claude`, `<root>/pi-agent`), and
keeps pi's generated environments in the root's state directory, so nothing Corvi writes for them
reaches your own configuration. Those directories start without a login. Use a root you keep, and
log in to it once:

```sh
CLAUDE_CONFIG_DIR=~/corvi-trial/claude claude auth login
PI_CODING_AGENT_DIR=~/corvi-trial/pi-agent pi auth login <provider>
bun run sandbox:server --root ~/corvi-trial
```

- The login is the user's to make. An agent that needs one asks for it, and runs the trial when
  `claude auth status` or `pi auth check --provider <provider>`, with the same variable set, says it
  is there.
- Never copy credentials from your own configuration into the root, and never point a sandbox at
  your own directories. A copied login is a second holder of the same tokens, and Corvi writes to
  the directories it is given.
- A `/login` made in a pi pane of the sandbox lands in `<root>/pi-agent` too: a pane's generated
  agent directory links `auth.json` there even before it exists. The command above is still the
  simplest way, since it needs no running sandbox.
- Starting the same root again keeps the logins and the `sandbox` change. Keep the root outside any
  repository and the temp directory. When you are done with it, stop the sandbox, log out with
  `claude auth logout` and `pi auth logout <provider>` (the same variables set), and delete the root.
- API keys exported in the shell that starts the sandbox reach its agents too.
- Only claude and pi are covered. `agy` uses your own `~/.gemini`, login and settings included, in
  a sandbox too. An empty `HOME` does not keep it from your login: it finds the keyring over the
  session bus, also with `DBUS_SESSION_BUS_ADDRESS` unset. A test that runs the installed agy gives it an
  `XDG_RUNTIME_DIR` of its own and a bus address that leads nowhere.
- A program that Node starts cannot open `/dev/stdin`: its input is a socket. Give a file, or let it
  read its standard input.

Without a login, test what Corvi does with a stub agent on `PATH` in an integration test, and try
what the agent itself does (a hook, a flag) with the real agent outside Corvi. Report that as what
it is: the two halves were tested, not the agent inside Corvi. A plan that asks for a live trial
says which of the two it means.

## Writing tests that do not flake

CI runs the browser jobs without `--retry`: a test that passes on a later attempt hides the defect. Only
the install of Chromium's system packages is tried again. Do
not make a job green with a retry or a longer sleep. `bun run flakes` says which tests failed, or
passed only on a later attempt, in the last CI runs. `bun run ci:watch` waits for the CI of the
checked-out commit, or of a pull request by number, and ends with the failed tests as soon as a job fails.

- **Wait for the state you assert**, not for a sign that it is coming. A list read once right after a
  click passes locally and fails on a slower runner.
- `until(read, want)` and `waitFor(what, read)` fail by themselves when time runs out. `poll(read,
  accept)` returns the last value whether or not it was accepted, so its result must be asserted.
  `settleLayout()` waits for fonts and boxes before a layout measurement.
- **A test's timeout is a plain number literal above 30s** (`45_000`), never `budget(…)`: the preload
  already scales it, and lint rejects the rest. Default waits are 30s; a test timeout at or below that
  cuts off the wait's own report, and Bun then kills the file's browser and server. The page harnesses
  start another browser (`launchFileBrowser`); a file with a server of its own cannot go on, and each
  later test says that an earlier one timed out: look at that one.
- **A fixed sleep says beside it why it is right**: the step of a poll or a retry, time that must really
  pass, or room for something that must not happen when no later event would prove it.
- A predicate for `page.waitForFunction` must not return a promise: a promise is truthy, so the wait
  ends at once. Read the value with `page.evaluate` inside `until` or `poll`.
- `expect(value, message)` never prints the message. Put what identifies the case in the compared
  value: `expect({ tool, version }).toEqual({ tool, version: pinned })`.
- A passing run prints no expected failure. Take `console.error` with `using errors =
  captureErrors()` and assert `errors.lines`.
- **A test written for a fix must fail without the fix.** Revert the fix, run that test alone, see it
  fail, and put the fix back. A fake that lets
  through what the real server refuses is the usual cause of one that does not.
- An unscripted fake operation fails visibly; it never returns empty success or falls back to live
  infrastructure. Prefer test clocks and readiness signals to sleeps. Live network tests need explicit
  opt-in and credentials.
- A test that reads what `bun test` prints sees other output on GitHub Actions (annotations) and in an
  agent's shell (no `(pass)` lines). Run it once as CI does:
  `env -u CLAUDECODE GITHUB_ACTIONS=true bun run test <file>`.
- A test of what a server does when a socket fails runs that server on Node, in a fixture like
  `apps/server/test/fixtures/socket-failures.mts`: under Bun a write to a reset socket fails silently,
  so the test passes without the handler.
- Git in a test has no identity, as in CI: commit with `commitIn`, or set one in the test's repository.

A failed browser test writes a screenshot, the DOM and a JSON record of the layout to
`CORVI_TEST_ARTIFACTS`, which CI uploads. Read the record before changing the test: it says which box
overflowed, which element had focus, and what the page logged.

## Toolchain and platforms

- `.tool-versions` pins the Bun and Node that CI runs; change a version there only. A Bun older than
  `engines.bun` is refused, because its `ws` and `node:http` shims fail socket tests for reasons of
  their own.
- `bun run setup` installs the dependencies, Playwright's Chromium and the Electron binary, and builds the
  terminal host, which needs Clang. Its own tests also need Clang's AddressSanitizer (Debian and Ubuntu:
  `libclang-rt-dev`). A test run builds the host again when its sources changed. Corvi runs
  the setup by itself in the worktrees it makes for a change (`.corvi/scripts/setup.script.md`); a checkout
  used in place needs it by hand. The runner refuses a checkout that is not set up, since a run whose
  browser files all skip reads like a pass.
- Electron's `node:fs` is not Node's: it presents an `.asar` archive as a folder. The server turns that
  off for itself (`process.noAsar`). `tests/integration/app/node-runtime.test.ts` is the only file that
  runs the server on Electron, so what depends on that runtime is proved there.
- CI's macOS job runs that file, all tests of the terminal host, and what only macOS proves: `apps/server/test/fileApiCase.test.ts`, whose renames by
  case alone need a case-insensitive file system (on Linux, a tmpfs mounted with `casefold`), and the Claude plugin's process lookups, which ask `ps`
  there and read `/proc` on Linux. The tests of the window in Blood run there as well.
- Before moving to another Electron version, run `bun run electron:check` with the candidate's binary.
  It checks the canvas font xterm's WebGL renderer builds, which no headless test sees.
- The terminals under test run `/bin/bash`; `CORVI_TEST_SHELL=/bin/zsh` tries another.
- `bun run effect:lint` gives Effect diagnostics. Do not suppress one to hide an incorrect dependency
  or error type.

Report skipped browser, native and platform checks separately from passes. Do not claim macOS coverage
from a Linux run.

CI balances its two browser shards by recorded durations, which it keeps fresh itself
(`scripts/timings.ts`). The `e2e` job is the one required check for all shards.

## Behavior that must remain protected

- An idea gets its checkouts at creation and still moves no ticket before work starts.
- Dirty worktrees cannot be removed by confirmation or force; unpushed work is acknowledged and
  its branch retained unless integration into the base is proven. In-place checkouts are not deleted.
- Destructive operations use fresh relevant facts, not stale dashboard answers.
- Completing/cancelling a change retains readable records/documents and reports partial failure.
- Browsing a dashboard starts no terminal. Detaching/restarting the server preserves host sessions;
  an explicit completion/cancellation stops only its owned session.
- Workspace configuration, credentials, and cached results do not cross contexts.
- Secrets are masked in client responses and logs; config writes retain owner-only permissions.
- The local HTTP and socket surfaces retain origin/host protections.
- Configuration and data migrations do not silently discard user content.

Add concurrent-update and interrupted-write tests when replacing the store. A read immediately
before a write does not prove atomicity. Treat retry safety and crash recovery as explicit contracts.

## Resource safety

Only ownership authorizes cleanup. Never use `pkill`, kill by port or process name, or a broad signal
to a process you did not start. Do not stop or automate the user's installed app to verify a change.

- `testRun()` and `testTempDir(label)` (`@corvi/test-support/temp`) give a run token and paths the
  cleaner can attribute to that run.
- `serverEnv(…)` isolates a spawned server's data, cache and configuration. `startTestServer(…)` also
  puts a stand-in for every harness program the machine lacks on its PATH. Both are in the server's
  helpers (`apps/server/test/helpers.ts`).
- A test server is spawned with `--corvi-test-run=${testRun()}`. Normal servers have no such marker.

Do not invent paths under the reserved `corvi-` prefix in the test temp base (`/tmp` on macOS,
`tmpdir()` elsewhere) or under `tmpdir()`: `scripts/clean-test.ts` sweeps both. New harness paths take
`testTempBase()` rather than `tmpdir()`; the shorter base keeps the terminal host's unix socket inside
`sun_path`.

Inspect first, then clean only the known run, with a token that run recorded:

```sh
bun run test:clean
bun run test:clean --kill --run="$CORVI_TEST_RUN"
bun run test:clean --prune --run="$CORVI_TEST_RUN"
```

A bare `--prune` removes nothing. `--all` is the broad escape hatch, not a substitute for knowing which
resources belong to a run.
