# Working on Corvi

Corvi is a modular application for a change, its repositories, terminals, and agents. It is not
an extension platform. Favor descriptive names, explicit types, immutable values, and APIs that
can be understood without reading their implementations.

## Design principles

Corvi's design choices trace back to a few root principles. Before a design choice, read the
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

Comments and tests are evidence of behavior; they do not override these guides.

## Before implementation

1. Identify the owning package and read its `AGENTS.md` and public API. `bun run outline <file-or-directory>`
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
- Capabilities own coherent domains; `change-operations` composes them. Storage does not launch agents,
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

A fresh checkout or worktree needs `bun run setup` first, and Clang for the terminal host. Then, from the repository root:

```sh
bun run typecheck
bun run lint
bun run format:check
bun run boundaries
bun run graph --check
bun run principles --check
bun run effect:lint   # some minutes: before a pull request
bun run test
```

Use `bun run test`, not bare `bun test`: the script isolates data and cleans up what it started.
`--affected` runs only the tests your changes need. The full suite takes about ten minutes, longer
than an agent shell's foreground limit: run it in the background and wait for it, then read its result
in `.test-run-result`: a wrapped command's exit code is not the run's. Do not save sources while it
runs: its page tests refuse a bundle that is not what its sources make ("apps/web/dist is stale").
Report failures and skips honestly.
Where `offload` is installed, prefer `bun run test:offload` for the full suite: the same tests in containers,
spread over the user's machines ([testing with offload](docs/guides/testing.md#testing-with-offload)).
When you review a change, rely on the checks its author reported: run only the tests that probe
something you doubt, not the full suite again.

For documentation changes, `bun run boundaries` checks the local links; also remove other references to
deleted guidance.

When the change affects the UI, look at it before calling it done, with
[the screenshot commands](docs/guides/testing.md#looking-at-the-interface) rather than a Playwright
script of your own. Judge what you see as a user would — every control named, nothing truncated into
a scrollbar — and fix the UI when it does not read. A screenshot that contradicts the page is a
capture problem first: check the live DOM before distrusting it.

To try a real claude or pi inside Corvi, use a kept sandbox root the user has logged in to; never copy
credentials into one ([live agent trials](docs/guides/testing.md#live-agent-trials)).

## Safety

- Tests must use isolated change/config/cache/state paths.
- Never stop processes by name, port, or resemblance to a test process, and never use `pkill`. Only
  explicitly owned resources may be stopped.
- Inspect leftovers with `bun run test:clean`, and scope cleanup to the known run
  ([resource safety](docs/guides/testing.md#resource-safety)). That section also says which temp
  paths are reserved: do not invent `corvi-` names there.
- Do not restart, reinstall, or automate the installed Corvi app to verify a change. Use an
  isolated development/test instance. The installed app may be running from another checkout, and a
  server started before its code was pulled does not know newer scripts until it restarts.
- Never commit unless explicitly asked.
- Never run `git stash`: every worktree of the repository shares one stash stack, so another session
  can pop your diff. To compare with the base, use a temporary worktree at the base commit and remove it.

## Documentation maintenance

Which document owns what is in the [documentation index](docs/README.md#maintaining-documentation).
Leave out what the code, its types or a command's `--help` already says, and link a rule instead of
repeating it. Do not keep session narratives, finished plans or the history of a change.

A package's `AGENTS.md` is short: what it owns and does not own, what each entrypoint is for,
surprising dependencies, invariants, and verification beyond the commands above.
