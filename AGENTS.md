# Working on Corvi

Corvi is a modular application for a change, its repositories, terminals, and agents. It is not
an extension platform. Favor descriptive names, explicit types, immutable values, and APIs that
can be understood without reading their implementations.

## Design principles

Corvi's design choices trace back to five root principles. Before a design choice, read the
[principles map](docs/principles/README.md) (one line per principle and decision), open only the
cards that bear on the task, and reason from them; say which node a choice follows from. A new
non-obvious choice, or one whose card's `context` no longer holds, gets a `*.decision.md` (or an
edit to one) under `docs/principles/`, with `from` and `because`; then `bun run principles`.

## Read first

- [Architecture](docs/guides/architecture.md): ownership, package layout, allowed dependencies.
- [API design](docs/guides/api-design.md): capability contracts and boundary types.
- [Effect conventions](docs/guides/effect-conventions.md): dependencies, failures, lifetimes.
- [Style](docs/guides/style.md): code and documentation conventions.
- [Testing](docs/guides/testing.md): verification and resource safety.

These guides define the **accepted layout**, and the implementation matches it: the application
lives in `apps/*`, capabilities in `packages/*`, integrations in `integrations/*`, and
`bun run boundaries` enforces the graph. For repository/change work, also read the
[concrete contract design](docs/design/repositories-and-changes.md). Comments and tests are
evidence of behavior; they do not override the target architecture.

## Before implementation

1. Identify the owning package and read its public API. `bun run outline <file-or-directory>`
   prints the current exports without implementations.
2. For a new or changed capability, describe its signatures, errors, dependencies, lifetime,
   and a realistic caller before implementing it. Use the API design checklist.
3. Internal APIs are replaced freely, without compatibility layers, and a user workflow may
   change, or occasionally break, when that makes the design simpler. Identify data migrations
   explicitly.
4. Ask before changing package ownership, dependency direction, architectural rules, or
   unresolved product behavior. Do not approve your own exception by editing a guide.

## Non-negotiable boundaries

- Cross-package imports use declared dependencies and explicit public exports, including types.
  No relative imports into another package's source, wildcard internal exports, or package cycles.
- Capabilities own coherent domains; workflows compose them. Storage does not launch agents,
  Git adapters do not render cards, and UI components do not construct backend commands.
- Imports do not read configuration, load integrations, start processes, or initialize mutable
  application state. Layers and application entrypoints own construction and cleanup.
- Required services remain required. Never fall back to real I/O when a service was not provided.
- Domain failures are typed values. HTTP status codes belong at the transport boundary.
- Public values are readonly. Private mutable state has one explicit owner and lifetime.
- Included integrations are ordinary workspace packages. Do not add custom-extension discovery,
  a public plugin SDK, hot-loading, or a universal registry to deliver a feature.
- Do not export implementation helpers solely for tests or add speculative generic frameworks.

## Verification

From the repository root:

```sh
bun run typecheck
bun run lint
bun run format:check
bun run boundaries
bun run graph --check
bun run principles --check
bun run test
```

`bun run test --affected` runs only the tests your changes need, chosen from the workspace
dependency graph ([testing](docs/guides/testing.md)). Use `bun run test`, not bare `bun test`: the
script isolates data and cleans up owned test resources. Report failures and skips honestly.
The full suite takes about ten minutes, longer than an agent shell's foreground limit: run it in the
background and wait for it, then read its result in `.test-run-result`: a wrapped command's exit code is
not the run's. Do not save sources while it runs: it builds the page bundle first, and
its page tests refuse a bundle that is not what its sources make ("apps/web/dist is stale").
A fresh checkout or worktree needs `bun run setup` first (dependencies, Playwright's Chromium and
the Electron binary; quick and safe to repeat). Corvi runs it in the new worktrees it makes for a change
(creation, a repository added later, a retried checkout, a reopen), in a window of its own
(`.corvi/scripts/setup.script.md`), which an agent started with the change waits for, and `workflow step` says when it failed or still runs; a checkout used in place needs it by hand. A server started before
the code it runs was pulled does not know newer scripts yet: restart the app after an update. The runner refuses a checkout that is not set up and
names it ([testing](docs/guides/testing.md)).
When you review a change, rely on the checks its author reported: run only the tests that probe
something you doubt, not the full suite again.
For documentation changes, also check local links and remove references to deleted guidance.
Do not claim target boundary checks exist before they are implemented.

When the change affects the UI, look at it before calling it done: start an isolated instance with
`bun run sandbox:server` (it prints the URL, and the `--stop <root>` command that ends it; for a
script, `--json` prints the URL and root as one line, `{"url":"…","root":"…"}`) and capture against it
with `CORVI_URL=<url> bun run shot [surface…] [--click <selector>]` — words pick catalog surfaces,
clicks drive the one picked into a state such as a tab or a settings section; `CORVI_HEADED=1`
when shots come out stale. After a page edit, run the `rebuild:` command it printed: `shot` notes
`stale-bundle` when the instance still serves the old page. For agent states (a tab or sidebar icon that is working, done or needs
input), start it with `--agents working,done,input`. For one dialog or surface, `bun run shot:fake <route> --click <selector> --wait <selector>` (`--context` right-clicks, for a menu)
captures it against the page tests' fake (`--wait` holds the picture until a state is there), with no instance to run, and `--theme <id>` in another theme
([interface](docs/manual/interface.md)). Use these rather than a Playwright script of your own:
bun resolves `playwright` from a script's directory, so one outside the repository cannot import it.
Judge what you see as a user would — every control named, nothing truncated into a scrollbar —
and fix the UI when it does not read. A screenshot that contradicts the page is a capture
problem first: a window other windows cover stops painting, and the shot then serves an old
frame. Check the live DOM before distrusting it.

To try a real claude or pi inside Corvi, use a kept sandbox root the user has logged in to; never copy
credentials into one ([live agent trials](docs/guides/testing.md#live-agent-trials)).

## Safety

- Tests must use isolated change/config/cache paths and a private tmux socket.
- Never stop processes by name, port, or resemblance to a test process. Never use `pkill` or
  an unqualified `tmux kill-server`. Only explicitly owned resources may be stopped.
- Inspect leftovers with `bun run test:clean`. Scope cleanup to the known run; see the testing guide.
- Do not invent paths with the reserved `corvi-` prefix under the test temp base (`/tmp` on macOS,
  `tmpdir()` elsewhere) or `tmpdir()`: `scripts/clean-test.ts` sweeps both, so a `corvi-` name
  there reads as a run. New harness paths take `testTempBase()` (`@corvi/test-support/temp`) rather
  than `tmpdir()`.
- Do not restart, reinstall, or automate the installed Corvi app to verify a change. Use an
  isolated development/test instance. The installed app may be running from another checkout.
- Never commit unless explicitly asked.
- Never run `git stash`: every worktree of the repository shares one stash stack, so another session
  can pop your diff. To compare with the base, use a temporary worktree at the base commit and remove it.

## Documentation maintenance

Keep current rules in the guides and user behavior in the manual; migration work belongs in one
current plan, deleted when complete.
Do not accumulate session narratives, archived plans, or repeated explanations in code comments.
Add a short package-local `AGENTS.md` when a package is extracted: owns, does not own, public
entrypoints, dependencies, invariants, and verification. Link shared rules instead of copying them.
