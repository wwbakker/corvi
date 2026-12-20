# Testing and verification

## Current commands

Run from the repository root:

```sh
bun run typecheck
bun run lint
bun run format:check
bun run boundaries
bun run graph --check
bun run test
```

`bun run graph --check` fails when the generated workspace graph in the
[architecture guide](architecture.md#the-actual-graph) is out of date: after changing a workspace's
`package.json` dependencies or a runtime edge in `architecture.json`, run `bun run graph --write`.

`bun run format` rewrites the code and configuration files with Prettier; `bun run format:check`
is the CI form. Markdown is content and is not formatted (`*.md` is in `.prettierignore`).

`bun run test` is the complete suite and runs in two passes: the non-browser files across workers
(under a minute), then the browser end-to-end files one at a time, server-and-browser each. The whole
takes about ten minutes, and so does `--affected` after a change to a package much of the UI needs:
past an agent shell's foreground limit, so run it in the background. Both passes run whatever the first one did, so
a failing unit test does not hide the browser results; the run exits non-zero when either failed.
Its last line is the result (`scripts/test-run.ts: passed`, or `FAILED (exit <code>)`), after the
cleanup's summary, so the end of the output is the answer even through `| tail`. The run also leaves
it in `.test-run-result` at the repository root, on one line with each pass's counts:

```
1797724457.3414024 FAILED (exit 1): unit 2781 passed, 3 skipped; browser 2 failed, 448 passed
```

Read that rather than the exit code of a command around the run: a pipeline's is its last command's, and
`bun run test > log; echo done` ends well whatever the tests did. The line starts with the run's token,
which the run prints first, and says `running` until the run ends. A run that stopped before its tests (refused arguments, a checkout
that is not set up, a failed web build) says `did not start (exit <code>)`; an interrupted one says
`did not finish`.
The runner refuses to start outside the repository root (exit 2): from a subdirectory it would find
and select the wrong files.

Each unit file runs with its own globals and module registry, so a `mock.module` or a configuration
held in memory does not reach another file. CI's `test` job runs the unit files in one process
(`CORVI_TEST_SERIAL=1`) with the same isolation; `CORVI_TEST_SERIAL=1 bun run test:unit` is that form
locally. The files of a browser pass share one registry, and so do those of a bare `bun test` and of
`bun run test` given file filters or only flags (`-t <name>`), which runs as one pass; use
`bun run test:unit <files>` to run several unit files isolated. Files on disk under the run's root are
shared in every form.

For a focused run, the wrapper's modes are available as scripts:

```sh
bun run test:unit         # the non-browser files, across workers
bun run test:e2e          # every browser end-to-end file, one at a time
bun run test:e2e:headed   # the same, with a browser window you can watch
bun run test:e2e:terminal # the terminal's browser files: tests/integration/e2e/terminal/ and packages/ui-terminal/test/
bun run test:e2e:rest     # every other browser end-to-end file
```

`test:e2e:terminal` and `test:e2e:rest` partition `test:e2e`, so together they cover exactly the
same files. The terminal group is a directory convention, not a semantic one: the browser files
under `tests/integration/e2e/terminal/` and `packages/ui-terminal/test/`, which run a terminal host. Browser
files that merely drive terminal UI (pages, the subagent change page) stay in the rest group.

Where a test lives: with the workspace it tests, in that workspace's `test/` directory
(`apps/*/test`, `packages/*/test`, `integrations/*/test`) — the server's in `apps/server/test/`,
with its fixtures (`helpers.ts`, `fakeRemote.ts`, `fixtures/`) beside them. A test that checks a
UI package's code belongs to that package even when the server's behaviour is what it mirrors:
the server's test pins what the server answers, the UI's what the page makes of it.

What needs the assembled application is the integration workspace, `@corvi/integration-tests` in
`tests/integration/`. Its devDependencies name every application and integration, so it runs on
any change to them or to what they import. It holds:
- `app/`: the CLI and MCP tests that start the real server, and the tests that read several
  integrations at once;
- `scripts/`: the tests of the repository's `scripts/`;
- `e2e/`: the browser end-to-end files against the real server, with the terminal group in
  `e2e/terminal/`;
- `helpers.ts`: their fixtures.

It is flagged `"integration": true` in `architecture.json`, so its tests may import the files of a
workspace they declare, and the repository's files outside every workspace (`scripts/`, not
prose), by relative path. The flag also lets them reach a declared workspace by path without a
runtime edge; an integration workspace declares no runtime edges, since its devDependencies are
what select it. Boundaries does not read the root files it imports, so a workspace one of them
imports is not checked against the declaration: that holds today because the workspace declares
every application and integration, and would need checking for a narrower one.
A UI package (`packages/ui-*`) tests its components in the browser on a test page of its own,
without the Corvi server: `packages/ui-terminal/test/page/` bundles the pane with `Bun.build` and
serves it from a small Node server that drives the real terminal host and socket bridge;
`packages/ui-corvi/test/page/` bundles the Corvi UI with a stub in its terminal slot and serves it
from an in-process `Bun.serve` that fakes the API it reads. Those tests run when the package or what
it depends on changes; what needs the whole app (windows, tabs, the dashboard, server restarts)
stays in `tests/integration/e2e/terminal/`, and the page tests that drive the app against the real server stay
in `tests/integration/e2e/` as the integration set. The browser launch and failure-evidence helpers they share
with the root suite are `@corvi/test-support/browser`.

A ui-corvi page test calls `usePageHarness(label)` once (`test/page/harness.ts`). That builds the
page, starts the fake and the browser, and closes pages and resets the fake after each test. The
test then opens a path with the answers it needs on top of the defaults in `test/page/answers.ts`.
Those defaults are typed against `@corvi/contracts`: a fresh install with one change (`CHANGE`)
in a workspace with no extensions. To make a different change's page answer, use `changePage(id,
title)`. A test that writes and reads back keeps the state in a handler. A GET the test answers by
path (`answers`) gets that answer even when its handler would have answered too, so a shared
handler's default for one path can be replaced without wrapping the handler. A handler may return a
promise, which holds the request until it settles: use it to catch a read in flight. These are shared:
- `fakeConfigFiles` (`test/page/configFiles.ts`): the shipped configuration files and each
  workspace's own, read by each type's own parser, so a file with a problem says so as it would from
  the server.
- `fakeChanges` (`test/page/changes.ts`): the changes list, creation and renaming.
- `fakeNotes` (`test/page/notes.ts`): the changes' notes and their widget.
- `fakePlans` (`test/page/plan.ts`): the plans under their revision contract, and an edit made
  outside Corvi.
- `fakeWorkflow` (`test/page/workflow.ts`): a change's workflow and the workflow files, under
  `@corvi/change-workflow`'s own rules.

A test fails when its page asked the fake for something it had no answer to, naming each
request: give a new endpoint a default in `answers.ts`, or answer it in the test. A test that
means a failure answers it with its own `handle` (a `Response` with the error status), which is
not counted. Keep the server's half of what a page test checks in the server's own tests: the fake
only answers as the server would.

The test page renders in React's `StrictMode`, which runs every effect twice on mount: a read made
on mount reaches the fake twice, so do not assert an exact number of them. Playwright treats an
`aria-disabled` button as disabled and waits for it to be enabled; to check that clicking one does
nothing, use `click({ force: true })`.

Whether a file runs as a browser file is still decided by what it imports, not where it sits:
Playwright, a launch helper from `tests/integration/helpers.ts` or `@corvi/test-support/browser`, or the page
harness. A named group
whose files are all missing fails with exit 3 rather than falling through to the whole suite.

Add `--repeat=N` to the runner to run the same mode N times without rebuilding, stopping at the
first failure. A single green run says little about a flake; use it with `-t` to reproduce one
instead of re-running by hand:

```sh
bun scripts/test-run.ts e2e-terminal tests/integration/e2e/terminal/terminal.test.ts -t "the tab menu closes" --repeat=10
```

To check that a test of a race or a regression tests its fix, revert the fix, run that test alone, expect
it to fail, and put the fix back. A test that still passes checks something else, however well it reads.
`-t` takes a regular expression, so escape a `+` or a parenthesis in a name; a run that says
`matched 0 tests` has checked nothing.

A test that reads what `bun test` prints sees other output elsewhere. On GitHub Actions Bun repeats each
error in an annotation, and in an agent's shell it leaves out the annotations and the `(pass)` lines. Count from
the summary and from lines that start with what you look for, and run the test once as CI does:
`env -u CLAUDECODE GITHUB_ACTIONS=true bun run test <file>`.

`bun run boundaries` checks the workspace dependency graph declared in `architecture.json`:
decoded imports, declared dependencies, deep imports, relative escapes, and cycles for extracted
packages. It also checks that only a harness's integration names it (`scripts/harness-names.ts`),
and that what a source comment or a guide names in backticks is there: a relative path next to
the comment, and a `@corvi/<package>/<entry>` the package exports (`scripts/code-references.ts`).
Negative fixtures for it live in `tests/integration/scripts/architecture.test.ts`.

Run tests through `bun run test`. The wrapper isolates the changes root, archive, configuration,
and state directory and runs owned-resource cleanup on exit. Bare `bun test` does not provide all
wrapper safeguards; do not use it as the final check.

## Running only the affected tests

`--affected` keeps the tests the changes need, with any mode (`bun run test --affected`,
`bun run test:unit --affected`, `bun scripts/test-run.ts --list e2e --affected`). The selection is
mechanical, not a guess about what a change might touch:

- The changes are every file that differs from the merge base with `origin/main` (or
  `--affected=<ref>`): committed, staged, unstaged, deleted and untracked.
- A changed file selects its workspace (`apps/*`, `packages/*`, `integrations/*`) and every
  workspace that imports it, directly or not (the workspaces' `package.json` dependencies,
  devDependencies included). Runtime edges (a workspace reaching another by path, declared in
  `architecture.json`) do not select: they say what the running application reaches, and the
  server serving the web bundle does not make every server test depend on the UI. A test that
  really reaches another workspace by path — starts its process, serves its build, runs its bin —
  belongs with the integration tests (`tests/integration/`). A test may still name a path its own
  sources produce (a PATH the server builds); what it does with the path is for review, since
  `bun run boundaries` cannot tell naming from running. Boundaries checks both kinds of edge, a
  test's path references included (an edge only a test names is stale), except a string in
  the arguments of a call to the workspace's own sources or to `expect`, which is data;
  `bun run graph` draws them ([the actual graph](architecture.md#the-actual-graph)).
- A test file runs when its own workspace is selected. The integration tests
  (`tests/integration/`) declare every application and integration, so they run whenever any
  of those, or anything they import, is selected.
- A changed file outside every workspace (the lockfile, the root manifest, `scripts/`,
  `bunfig.toml`, CI) selects everything. Prose (`docs/`, root `*.md`) selects
  nothing.
- A changed `scripts/**/*.ts` that no other file names selects nothing: its base name appears in
  no test, script, manifest or workflow (prose does not count), so no test can depend on it. Any
  mention keeps "everything"; the report says which scripts were set aside.

The selection and the reason for each workspace go to stderr. Locally, a stray untracked file at
the root of the repository (not `*.md`) makes the selection everything; the report names it. When nothing is selected the run
passes without starting `bun test`. A pull request's CI runs the affected tests; a push to `main`
runs the whole suite.

A package's own tests run only when it or one of its dependencies changes, so a test that needs
only one package belongs in that package's `test/` directory rather than in `tests/integration/`.

`bun run screens` compares pictures for a person to judge: a local tool outside this suite, and not a
replacement for the page tests ([Checking the interface](../manual/interface.md)). Its `--check` is
part of the suite (`tests/integration/e2e/screenCatalog.page.test.ts`): every surface of the catalog
must arrive on the fixture. When it fails after a change to the interface, update the entry in
`scripts/screens/screen-catalog.ts`, or the fixture in `scripts/screens/screens.ts`, in that change.

## Watching a browser test

Browser tests are headless by default: that is the only mode CI can run, and the suite is judged
there. `CORVI_HEADED=1` opens the window instead — `bun run test:e2e:headed` for the browser suite,
or any mode through the runner for the files you mean:

```sh
bun run test:e2e:headed packages/ui-corvi/test/dashboard.page.test.ts -t "the notes card"
CORVI_HEADED=1 bun scripts/test-run.ts e2e-rest --repeat=3
```

Extra arguments reach the runner as usual, so a file filter, `-t` and `--repeat` all apply. The
launch keeps Chromium's two occlusion flags, so a window that another window covers still paints
and a watched run shows the page the test reads. Watching is for seeing a page the way a person
does and for finding where a flake stalls; it is not verification, since frame timing and focus
differ from the headless run.

A browser that is not installed is a skip inside the test file — the rest of Corvi works without
one — but `bun run test` refuses to start a run that selects browser files without it (exit 5,
below), since a run of skips reads like a pass. A browser that is installed and cannot start is a
failure, because that is a broken install or a headed run on a box
with no display, and neither is something a green suite should hide.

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
  a sandbox too.

Without a login, test what Corvi does with a stub agent on `PATH` in an integration test, and try
what the agent itself does (a hook, a flag) with the real agent outside Corvi. Report that as what
it is: the two halves were tested, not the agent inside Corvi. A plan that asks for a live trial
says which of the two it means.

## CI and flakes

CI installs the Bun and Node that `.tool-versions` pins — the versions the suite is verified in —
and mise or asdf switch a development checkout to the same pair; an unpinned toolchain makes a
CI-only failure look like a code failure. Change a version in that file only: ci.yml reads it
(`tests/integration/scripts/toolchain.test.ts` fails when a CI step names a version of its own),
and `bun run test` warns when the Bun or Node it runs on is not the pinned one. The browser jobs
run without `--retry`: a test that passes on a later attempt hides the defect that reddened it, so
a flake is meant to be red. Only the install of Chromium's system packages is tried again
(`scripts/ci-chromium.sh`), since a runner can start without its package sources. Do not make a job
green by adding a retry or a longer sleep. Wait for the condition instead — `budget()` scales a deadline,
`settleLayout()` waits for fonts and for the page's boxes to stop moving before a layout
measurement, and a gate (the new session exists, the tooltip is visible) beats a guessed pause.

A fixed sleep (`Bun.sleep`, `waitForTimeout`) is right in three places, and says beside it which one it is:
the step of a poll or a retry, time that must really pass (an idle limit, a heartbeat), and room for
something that must not happen, when nothing that happens later would prove it. Prefer that later event:
a second delivery of one line would come before the next line.

A predicate for `page.waitForFunction` must not return a promise: a promise is truthy, so the wait ends at
once and checks nothing. Read the value with `page.evaluate` inside `until` or `poll` instead.

`until(read, want)` fails when its deadline passes
(`until: gave up after …ms at <file:line>: wanted …, last read …`), and so does
`waitFor(what, read)`, which names the fact that never arrived. Neither result needs an assert: a
wait that does not hold fails its test, rather than costing its whole scaled budget (minutes in CI)
and still passing. `poll(read, accept)` is for a caller that checks the value itself, because it
accepts more than one value or builds its own failure message. It returns the last value it read
whether or not `accept` took it, so its result must be asserted. A poll that runs out says so on
stderr (`poll: gave up after …`), and a run that prints one has a wait to fix, not noise.

Wait for the state you assert, not for a sign that it is coming. A page test that reads a list once
right after a control turns on, a scope changes or a tab is clicked passes locally and fails on a
slower CI runner, where the answer lands a moment later: wait for the option, the class or the
request itself (`locator.waitFor`, `until`), and read what is current from the page before acting
on it rather than assuming what an earlier test left.

A passing run prints no expected failure: a line such as "the install stopped" reads as a problem with
the run. When the code under test reports on `console.error`, take it with
`using errors = captureErrors()` (`@corvi/test-support/console`) and assert `errors.lines`.

`expect(value, message)` type-checks under bun:test and the message is never printed: a failure
shows only the received value. Put what identifies the case in the compared value instead
(`expect({ tool, version }).toEqual({ tool, version: pinned })`), so a failure in a loop says which
iteration it was.

A test's own timeout must be longer than the default wait, which is 30s for Playwright's waits and
for `until`, `waitFor` and `poll` alike. When they are equal, a stuck wait is cut off by Bun's test
timeout instead of failing inside the test: the wait's own report is lost, no failure capture is
written, and Bun kills the processes the file started: its browser, and its test server if it has one.
The page harnesses start another browser for the next test (`launchFileBrowser`). A file with a server of its own
cannot go on, and each later test fails saying that an earlier one timed out: look at that one. The runner gives every mode a 45s default test
timeout for this reason; a test that sets its own keeps it above 30s.

A test's own timeout is a plain number literal: `test("…", async () => {…}, 45_000)`, never
`budget(45_000)` or a named constant built from it. Test timeouts scale like wait deadlines: the
runner passes its default through `budget()`, and the `bun:test` preload
(`scripts/test-timeouts.ts`) passes every timeout given to `test`, `it`, their modifiers and the
hooks through `budget()`, so `CORVI_TEST_WAIT_SCALE` and the machine's load stretch a test and its
waits together. A `budget()` written at the call site would be scaled twice, and Prettier
re-indents the whole test body around anything but a literal; lint rejects it. A test that waits
with the default 30s budget sets a timeout above 30s, so the wait, not Bun, reports the failure.

CI splits the non-terminal browser files across two jobs with `--shard=<i>/<n>` (also with
`--list` and after `--affected`), balanced by recorded per-file durations. A file without one
counts as the median, so stale timings only unbalance the shards. The `e2e` job after the shards
is the one required status check for all of them, so changing the number of shards needs no
change to the branch rules.

The durations keep themselves fresh in CI, without commits. On a push to main, every test job runs
with `--record-timings=<path>`, which writes only what that run measured, and uploads the result.
The `timings` job merges these recordings onto the previous merge and saves the result to the
Actions cache. On every run, `e2e-plan` restores the newest cached copy once and hands it to both
shards through `CORVI_TEST_TIMINGS`, so the two shards always split by the same copy. When the
cache is empty, the shards use the committed `scripts/timings.json` instead. Local runs also read
the committed file. Two commands refresh it: `bun run timings:pull` fetches CI's latest merge (the
`timings` artifact, through `gh`), and `bun run timings` runs the whole suite locally and merges
its times (`bun run timings e2e-rest` runs one mode). A merge drops files that no longer exist.

`bun run flakes [--limit=N]` reads the last N CI runs through `gh` and reports which
tests failed and which passed only on a later attempt. It is how the flake rate is checked after
a change; the parser is pinned in `tests/integration/scripts/ciFlakes.test.ts`.

A failed browser test writes a screenshot, the page's DOM, and a JSON record of the viewport,
document and layout boxes to `CORVI_TEST_ARTIFACTS`; the pages still open at the end of a file
are recorded too, by `closePages()`. CI uploads that directory when a job fails. Read the record
before changing a test: it says which box overflowed, which element had focus, and what the page
logged.

`bun run test` runs the terminals under test in `/bin/bash`, as CI does, whatever your own shell is.
`CORVI_TEST_SHELL=/bin/zsh bun run test:e2e:terminal` tries another one.

Every `bun test` run is isolated from the real config and change directories either way:
`scripts/test-isolation.ts` (wired in `bunfig.toml`) points the changes root, archive,
configuration and state directory — and the agents' session stores archiving reads
(`PI_CODING_AGENT_DIR`, `OPENCODE_DB`), and Claude Code's configuration directory (`CLAUDE_CONFIG_DIR`), where Corvi writes workspace trust — at a per-run temp root whenever the wrapper has not
already: the same names the wrapper exports, and no more (sockets and caches stay the fixtures'
job). It replaces a value the shell exported too: outside the wrapper that is the user's own
location (an Omarchy or Corvi pane exports `XDG_STATE_HOME`), never a test's. So a lone
`bun test apps/server/test/foo.test.ts` cannot write `~/.config/corvi/config.json` or read
someone's agent sessions (`apps/server/test/isolation.test.ts` is the tripwire: every location
lies under the test temp base; `tests/integration/scripts/test-isolation.test.ts` runs a bare
probe with them exported). What a bare run still lacks is the wrapper's shared
per-run root and its cleanup trap.

Git reads a configuration of the run's own too (`isolateGit`), not yours: it has no identity and
forbids git to derive one, so a commit that names none fails on your machine as it does in CI. Commit
with `commitIn` (the server's helpers), or set the identity in the test's repository.

The runner refuses a Bun older than `engines.bun` in `package.json` (exit 4): older Bun ships
`ws` and `node:http` shims that fail the gateway, socket and pairing tests for reasons of their
own. The pin in `.tool-versions` must satisfy that range, which the toolchain test checks.

A fresh checkout or worktree is set up with `bun run setup` (`scripts/setup.ts`): it runs
`bun install --frozen-lockfile`, `bunx playwright install chromium` (browser tests) and
`bun run electron:install` (the Electron binary, which `bun install` leaves for first use), and is
quick and safe to run again. Corvi runs it by itself in the new worktrees it makes for a change
(the repository's `onCreate` script, `.corvi/scripts/setup.script.md`); a checkout used in place
needs it run by hand.
The tests that need the Electron binary do not skip when it is missing or does not match the
installed `electron` package, because a skip would hide the only proof of the app's runtime:
`tests/integration/app/node-runtime.test.ts` runs the server on Electron's Node, and
`tests/integration/e2e/desktopBrowserTabs.page.test.ts` is the one check of a browser tab's
`<webview>` in the app's window (the page tests frame the page instead). That one opens this
checkout's window on an isolated server, in an X server of its own (`Xvfb`, on a display number it
picks, never the desktop's), so it skips only where there is no `Xvfb`. So the runner checks before
the web build: without `node_modules`, when one of those tests is selected without a matching
Electron binary, or when any browser file is selected without
Playwright's Chromium, it exits 5 listing what is missing and naming `bun run setup`. The browser
files themselves only skip without Chromium (bare `bun test` still does), but a run whose browser
files all skip reports nothing failed, and that reads like a pass.

Before moving to another Electron version, run `bun run electron:check`, with the candidate's
binary as its argument: it asks Chromium whether it still accepts the canvas font xterm's WebGL
renderer builds, which no headless test can see because they all take the DOM renderer.

Report skipped browser/native/platform checks separately from passes. Do not claim macOS coverage
from a Linux run.

One environment trap around the page tests. The bundle one no longer fails silently: page tests
serve the built bundle, so a bare `bun test` after an edit runs `apps/web/dist` as it was — the
page tests refuse a bundle that is not what the sources make (`requireFreshWebBundle`; a touched file
changes nothing, an edit in any bundled package does) and name the build that fixes it
(`bun run build:web`; `bun run test` builds when the run has a browser test, or when there is
no bundle yet — a run of server or package unit tests reuses the bundle there is, since they only
need a page to serve).

The node-pty dependency is pinned for working native prebuilds, including executable permission
on the macOS spawn helper. A successful install alone is not a native-runtime test:
`tests/integration/app/node-runtime.test.ts` checks spawn, output, resize, exit, and shutdown on a
terminal host under Node and on the one the server starts under Electron's Node. CI runs it on
Linux x64 (`test`) and on Apple silicon macOS (`test-macos`, the only job that uses the spawn helper).
That job also runs `apps/server/test/fileApiCase.test.ts`, whose renames by case alone need a
case-insensitive file system to prove anything; on Linux, a tmpfs mounted with `casefold` is one.
It runs the Claude plugin's process lookups too (`processes.test.ts` and `children.test.ts` in
`integrations/claude/test`), which read `/proc` on Linux and ask `ps` elsewhere.
Intel Macs are not supported, so no job runs the Intel macOS prebuild and its own spawn helper,
and moving the pin needs no run on one.

`bun run effect:lint` is available for Effect diagnostics. Do not suppress a diagnostic to hide
an incorrect dependency or error type. Record any existing blockers separately from new failures.

## Target test structure

As packages are extracted, keep unit/adapter tests with their owner and application integration
and browser tests with the apps. Retain one root command that runs **all** suites and preserves
resource isolation. Verify new packages are included in that command and in CI.

- **Pure rules:** validation, state transitions, parsing, safety assessments, and model projection.
- **Capability contracts:** expected failures, absence, cancellation, state isolation, and cleanup.
- **Adapters:** exercise real Git/file/PTY behavior with isolated fixtures; use recorded or fixture
  provider responses by default. Live network tests require explicit opt-in and credentials.
- **Workflows:** test ordered steps, partial failure, retries, conflicting requests, and progress.
- **Transport/client:** request and response encoding, error mapping, malformed input, SSE/socket
  disconnection, origin checks, and cancellation.
- **UI:** preserve current user flows in a real browser; do not substitute implementation snapshots
  for interaction assertions.

A test of what a server does when a socket fails runs that server on Node, the app's runtime, in a
fixture like `apps/server/test/fixtures/socket-failures.mts`. Under Bun, which runs the tests, a write to a
reset socket fails silently, so the test passes without the handler it is there for.

Use Layers to supply fakes. An unscripted fake operation fails visibly instead of returning empty
success or falling back to live infrastructure. Prefer Effect test clocks and readiness signals
(Deferred, events, received requests) to arbitrary sleeps. Keep Promise execution in a small test
harness; tests can compose Effects directly without publishing Promise wrappers from production.

A test written for a fix must fail without the fix. Check it once by hand: take the fix out, run
that one test, see it fail, and put the fix back. A test that passes either way proves nothing,
however close it looks to the bug. A fake that lets through what the real server refuses is the
usual cause, so give the fake the server's rule, and share the rule when you can.

## Required architecture checks

These are **refactor deliverables**, not checks already implemented by the current lint config.
`bun run boundaries` already enforces items 1 and 2 for extracted workspaces; the remaining
checks apply as the packages and apps are extracted:

1. Resolved imports obey the package graph, including types and dynamic imports.
2. Undeclared workspace dependencies, deep imports, bypass aliases, and package cycles fail.
3. Public service/model imports perform no application initialization or resource acquisition.
4. Browser/client bundles contain no Node, native, backend, or unintended integration code.
5. Canonical schemas retain identity where reexported; server/client codecs agree.
6. Application/service instances can be constructed twice without shared mutable state.
7. Scope closure releases owned processes, sockets, listeners, and fibers without stopping
   persistent sessions or unrelated resources.
8. Node and Electron's Node resolve the packaged entrypoints and native adapters successfully.

Add negative fixtures: a check that never rejects a forbidden edge is not evidence of enforcement.
Keep the existing lint protection until the replacement covers its boundary.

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

Only ownership authorizes cleanup. Never use `pkill`, kill by port/process name, or a broad signal
to a process you did not start. Do not stop or automate the user's installed app to verify a change.

The fixtures every workspace's tests share are `@corvi/test-support`; the server's own are
`apps/server/test/helpers.ts`, and the page tests against the real server add theirs in
`tests/integration/helpers.ts`:

- `testRun()` (`@corvi/test-support/temp`) gives a validated run token: two lowercase base36
  words separated by a dot, and claims the run's pid-file.
- `testTempDir(label)` (`@corvi/test-support/temp`) allocates paths the cleaner can attribute to
  that run.
- `runSh(...)` (the server's helpers) runs a command that has to succeed and throws what it printed
  when it does not. Use `runShResult(...)` only where the test reads the failure from `code`.
- `serverEnv(...)` (the server's helpers) isolates data/cache/config for a spawned server.
- `startTestServer(...)` (the server's helpers) also puts a stand-in for every harness program the
  machine lacks last on the server's PATH (`withHarnessStandIns`, `@corvi/test-support/server`), so
  every harness is offered as on a machine that has them all, and CI answers as a laptop does. An
  installed program stays the real one. A test that wants a harness missing passes its own `PATH`.
- `requireFreshWebBundle()` (`tests/integration/helpers.ts`) refuses a page run whose built bundle is older
  than the sources it is built from — the silent trap above, made loud;
  `tests/integration/app/webBundle.test.ts` pins both directions.
- Spawn a test server as Node plus `apps/server/src/server.ts` and `--corvi-test-run=${testRun()}`; preserve
  the ownership marker when the entrypoint moves. Normal app/dev servers have no test marker.

Do not invent unrelated paths under the reserved `corvi-` prefix in the test temp base (`/tmp` on
macOS, `tmpdir()` elsewhere) or under `tmpdir()`: `scripts/clean-test.ts` sweeps both, so only
`bun run test:clean --prune --all` treats unowned entries there as leftovers and the default leaks
them rather than guess whose they are. New harness paths — anything that becomes a run directory,
pid-file or lock — take `testTempBase()` from `@corvi/test-support/temp` rather than `tmpdir()`; the
shorter base keeps the terminal host's unix socket inside `sun_path`.

Inspect first, then clean only the known run:

```sh
bun run test:clean
bun run test:clean --kill --run="$CORVI_TEST_RUN"
bun run test:clean --prune --run="$CORVI_TEST_RUN"
```

Use a nonempty token actually recorded by the run; do not manufacture one to claim ownership.
A bare `--prune` removes nothing — only an explicit `--run="…"` removes that run's leftover paths,
and `--all` is the broad escape hatch. Broad cleanup options are not a substitute for knowing
which resources belong to a run.

## Documentation checks

For documentation changes, check relative links and references to deleted files, inspect the diff,
and run the full verification commands. Proposed paths are code examples, not broken links.
Manuals describe current behavior; architecture guides describe the target until migration is done.
