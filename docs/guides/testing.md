# Testing

## Commands

```sh
bun run typecheck
bun run lint               # TypeScript and Blood
bun run format:check       # `bun run format` rewrites; Markdown and Blood are not formatted
bun run references         # what guides and comments point at is there
bun run principles --check
bun run test               # everything
bun run test tests/server feedback   # only the files whose path has one of these in it
bun run test --not=apps/window       # all but the files whose path has this in it
bun run test tests/server/test/devices -t "a revoked device" --repeat=10
```

`bun apps/server/src/build.ts --test` runs only the types and the Blood tests of the server, and `bun run test:window` those of the
window. Neither lints.

`bun run test` builds the server and the terminal host first, and takes a minute or two: longer when Blood's libraries are
not built yet. Its last line is the result, which is also in `.test-run-result` with the counts: a pipeline's exit code is
that of its last command. `-t` takes a regular expression, and one that matches nothing has checked nothing.

Do not use `bun test`. It is kept away from your own configuration, changes and agents too, but builds nothing and cleans
nothing up.

A checkout needs `bun run setup` once. Corvi runs that by itself in a worktree that it makes
(`.corvi/scripts/setup.script.md`).

## Where a test is

| What it tests | Where |
| --- | --- |
| What a client of the server depends on: HTTP, events, WebSockets, the `corvi` command, MCP, the files | `tests/server`, whose [notes](../../tests/server/AGENTS.md) have the rules |
| What is this server's own: whom it answers, how it starts and stops, what it survives | `apps/server/test` |
| The rules of one Blood package | `src/<name>_tests.blood` in it |
| The window, over a made-up server | `apps/window/app/src/sample` and the tests beside each screen |
| The terminal host | `packages/terminal-host/test`, against real ones |
| What runs inside an agent | `integrations/<agent>/test`, and `tests/server/test/hooks.test.ts` |
| Corvi with the opencode that is installed | `tests/server/test/opencode.test.ts` |
| A script | `tests/scripts` |

Prefer the outside: a test in `tests/server` is still right after the code behind it is written again. A test in Blood is for
rules with many cases, such as parsing and orders of things.

The window's tests press the drawn controls without opening a window. `Model.opened()` is over the made-up server, and
`Model.empty()` over none, for a test that gives the answers itself. They skip on a Linux computer without the libraries that
the window is built with ([installing](../manual/install.md)).

## Testing with offload

[`offload`](https://github.com/wwbakker/offload) runs a command in a container, with the files of this checkout, on whichever
of the user's machines has room. `bun run test:offload` gives it the tests, and takes the same names of files.

- A job has the files as they were when it started, so you can go on editing.
- All that it printed is in `.offload/test.log`. `no result` says nothing about the tests: the job ended before them.
- `offload.Dockerfile` is what they run in. It does not have the window's libraries, and no macOS.

## Looking at the interface

After a change of what the window shows, look at it as a user would: every control has a name, nothing is cut off, and it can
be done with the keys. For a person, and beside the installed Corvi:

```sh
bun run app:try                                           # this checkout's window, on a sandbox server of its own
bun run app:try --drawn                                   # over made-up work: something on every page, but no terminals
```

Closing the window ends all of it. The user can do the same with **Try it** in the update dialog. For an agent, on Linux without a
screen:

```sh
bun apps/window/src/build.ts --shots <folder>             # a picture of every screen, over the made-up server
bun apps/window/src/build.ts --shots <folder> configuration-new project   # of the screens with one of these in their name
bun apps/window/src/build.ts --shots <folder> --size 760x500   # and in a window of another size
bun apps/window/src/drive.ts --try --drawn < steps        # the window over made-up work, used with a pointer and keys
bun apps/window/src/drive.ts --try < steps                # the same on a sandbox server, which goes after the last step
bun apps/window/src/drive.ts --server <url> < steps       # or on a server that you started
bun apps/window/src/drive.ts --home <folder> --bar < steps   # or an app installed in a folder, with a bar that shows its tray icon
```

What the window does with a workspace of another computer is tried on two servers. `--far` starts the second one and pairs it;
with a commit (from #290 on) that is an older Corvi, as the other computer has until somebody updates it:

```sh
bun run app:try --far                                     # both servers are of this checkout
bun apps/window/src/drive.ts --try --far <commit> < steps # and here the second one is older
bun run sandbox:server --far <commit>                     # only the servers; --away <root> and --back <root> turn the second off and on
```

Try an older one when a change is about what the window asks of a server, or the answer to it. No test does that by itself: the
tests have a second server of this checkout only.

`drive.ts` says in its header which steps it knows, with `away` and `back` for the second server. Use it when a change is about what has the keyboard, or what is under the
pointer. A server to look at is a sandbox:

```sh
bun run sandbox:server                              # one change; prints its address and how to stop it
bun run sandbox:server --agents working,done,input  # and a window for each state of an agent
bun run sandbox:server --seed docs                  # and a workspace with the files of docs/
bun run sandbox:server --remote --json              # for a script or a phone: one line with addresses and a pairing code
bun run sandbox:server --stop <root>                # ends it, from anywhere
```

It runs until it is stopped: start it in the background, never in a shell with a time limit. **Never test with the installed
app**, and never let a server from a checkout use its files.

A picture is drawn once, and nothing in it is measured. So in one of another size the text of an editor is still wrapped for the usual one, and
what goes under a file where there is little room is still beside it. Use `drive.ts` to look at those.

The pictures of the manual (`docs/images`) are some of those that `--shots` makes. Take them again when they are wrong, and
look at them before you commit them.

## Measuring how Corvi opens

```sh
bun run measure                    # how long this checkout takes to open, and its memory then
bun run measure --app <folder>     # the same of programs that are built already, in one folder as an installer puts them
```

Use it when a change is about the start, the memory, or what is read when the window opens. Compare with the version before it, on the
same computer and the same day: run the same command in a temporary worktree of that. It opens Corvi on a desktop that nobody sees, over made-up work, on
Linux, and takes about two minutes. The header of `apps/window/src/measure.ts` says what the figures are. No test holds Corvi to
them: they depend on the computer and on what else it does. A version from before this command (2027-01-01) has to be built into
a folder for `--app`, with its own `buildParts` and `placeParts` (`apps/window/src/parts.ts`). The figures that Corvi tells of itself are in
[a decision](../principles/decisions/corvi-in-blood.decision.md#measured), with their date.

## Live agent trials

A live trial runs a real agent in a change of a sandbox. That gives claude and pi folders for their configuration in its own
root (`<root>/claude`, `<root>/pi-agent`), which start without a login. Use a root that you keep, and log in to it once:

```sh
CLAUDE_CONFIG_DIR=~/corvi-trial/claude claude auth login
PI_CODING_AGENT_DIR=~/corvi-trial/pi-agent pi auth login <provider>
bun run sandbox:server --root ~/corvi-trial
```

- The login is the user's to make. An agent that needs one asks for it, and goes on when `claude auth status` or
  `pi auth check --provider <provider>`, with the same variable set, says that it is there.
- Never copy a login out of your own configuration, and never point a sandbox at your own folders. Two holders of the same
  tokens end each other's login, and Corvi writes to the folders it is given.
- Starting the same root again keeps the logins and the change. Keep it outside any repository and the temporary folder. When
  you are done: stop the sandbox, log out with the same variables set, and delete the root.
- API keys in the shell that starts the sandbox reach its agents too.
- `agy` uses your own `~/.gemini` with its login and settings, in a sandbox too: it finds the keyring over the session bus,
  also with an empty `HOME`. A test that runs the installed agy gives it an `XDG_RUNTIME_DIR` of its own and a bus address that
  leads nowhere.
- opencode finds no login of yours either: that is in `XDG_DATA_HOME`, which is `<root>/data` there.
- opencode does not make the folder of its database (`OPENCODE_DB`), and ends at once without it.

Without a login, test what Corvi does with a stand-in on the PATH, and what the agent does by itself outside Corvi. Say in
your report that these were the two halves, and not the agent inside Corvi.

## Writing tests that do not flake

CI repeats no test that failed: one that passes the second time hides something. `bun run flakes` says which tests failed in
the last runs of CI. In a change of Corvi, `corvi checks await` waits for the CI of
its pull requests. `bun run ci:watch` does that for this commit or any pull request, and also names the tests that failed.

- **Wait for what you assert**, not for a sign that it is coming. `until(read, want)` and `waitFor(what, read)` fail by
  themselves when it takes too long. `poll` answers the last value either way, so assert that.
- **A test's time limit is a plain number above 30 seconds** (`45_000`). It is scaled for a slow machine by itself, and a
  shorter one ends the test before a wait can say what it waited for. The linter holds you to it.
- **A fixed sleep says beside it why it is right**: the step of a poll, time that really has to pass, or room for something
  that must not happen.
- `expect(value, message)` never prints the message. Put what tells the cases apart in what you compare:
  `expect([name, found]).toEqual([name, wanted])`.
- **A test for a fix has to fail without the fix.** Try that.
- A stand-in that is asked something it has no answer to fails, and says so. It never answers that all is well.
- A run that passes prints no errors. Take those that you expect with `captureErrors()`.
- A test that reads what `bun test` prints sees something else on GitHub and in the shell of an agent. Run it once as CI does:
  `env -u CLAUDECODE GITHUB_ACTIONS=true bun run test <file>`.
- Git has no name and address in a test, as in CI: give them to the repository that the test makes.

## Computers and versions

- `.tool-versions` has the Bun of CI, and `packages/blood` the Blood. Nothing else names them, but for `offload.Dockerfile`.
- Building needs Clang, and on Linux the files to build with libcurl and the window's libraries
  ([installing](../manual/install.md)). The tests of the terminal host also need Clang's AddressSanitizer (`libclang-rt-dev` on
  Debian and Ubuntu).
- CI runs everything on Linux, [in parts](../principles/decisions/ci-tests-in-parts.decision.md) that are named in
  `.github/workflows/ci.yml`; its job `test` is green when all of them are.
- On macOS it runs [only what is specific to that](../principles/decisions/macos-once-a-night.decision.md): once a night when
  `main` changed, and in a pull request that changes such a thing (the paths in `.github/workflows/macos.yml`). Much is another
  program there: AppKit and Metal, libcurl, the poller, looking up processes, and a file system that takes `A` and `a` for one name. A new test
  of such a thing goes in that workflow too. `gh workflow run macOS --ref <branch>` runs it for a branch before the merge.
- A macOS job that is cancelled without a step got no runner: nothing was tested, and the next hour of the night tries again. One
  that failed is about all that was merged since the last one that tested and passed. In
  `gh run list --workflow macOS --branch main` a green run of less than a minute had nothing to test, and does not count.
- On Windows too it runs [only what is specific to that](../principles/decisions/windows-platform.decision.md), when a pull request
  or a merge changes such a thing (the paths in `.github/workflows/windows.yml`): the installer and its launcher, terminals, batch
  files, processes and libcurl. Tests for it are in files called `windows.test.ts`, and in Blood have `@tag("windows")`.
  `gh workflow run Windows --ref <branch>` runs it for another branch.
- Do not claim that something works on macOS or Windows from a run on Linux. Say which checks were skipped, apart from what passed.
- Terminals under test run `/bin/bash`. `CORVI_TEST_SHELL=/bin/zsh` tries another.

## What must stay protected

- A change gets its checkouts when it is made, and still moves no ticket before the work starts.
- A worktree with uncommitted work is not removed, by no confirmation. Commits that were not pushed are confirmed, and their
  branch stays unless they are in the base. A checkout that is used in place is never deleted.
- What removes, merges or deploys looks at the facts of that moment.
- A change that is completed or cancelled stays readable, and says what of it failed.
- Looking around starts no terminal. A server that stops ends none; completing or cancelling a change ends its own.
- Configuration, accounts and remembered answers of one workspace never reach another.
- Secrets are left out of answers and logs, out of the config file and its `.bak`, and `secrets.json` stays readable for its owner only.
- The local port refuses other websites and other names.
- A migration throws nothing away silently.

## Resource safety

Only what you started is yours to stop. Never use `pkill`, and never end a program by its name, its port or because it looks
like one of a test. The Corvi that is used runs the same programs.

- A run has a name (`testRun()`), and `testTempDir(label)` makes folders that have it: `corvi-<name>-…` in `/tmp`. A server
  under test has it in its command line (`--corvi-test-run=<name>`). That is what `scripts/clean-test.ts` goes by.
- `serverEnv` gives a server folders of its own. `tests/server` also keeps the user's accounts, agents and what powers a
  computer off from it.
- Make no folder of your own that begins with `corvi-` in the temporary folder: the cleaner takes it.

Look first, and then clean only the run you know:

```sh
bun run test:clean
bun run test:clean --kill --prune --run=<name>
```
