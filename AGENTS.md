# Working on Corvi

Corvi is a modular application for a change, its repositories, terminals, and agents. It is not
an extension platform. Its programs are in Blood; TypeScript on Bun is for builds, scripts and tests. Favor descriptive names, explicit types, immutable values, and APIs that
can be understood without reading their implementations.

## Design principles

Corvi's design choices trace back to a few root principles. Before a design choice, read the
[principles map](docs/principles/README.md) (one line per principle and decision), open only the
cards that bear on the task, and reason from them; say which node a choice follows from. A new
non-obvious choice, or one whose card's `context` no longer holds, gets a `*.decision.md` (or an
edit to one) under `docs/principles/`, with `from` and `because`; then `bun run principles`.

## Read first

- [Architecture](docs/guides/architecture.md): the programs, their packages, and which uses which.
- [API design](docs/guides/api-design.md): what a package offers, and the HTTP API.
- [Writing Blood](docs/guides/writing-blood.md): the compiler, services, failures, files.
- [Style](docs/guides/style.md): code and documentation conventions.
- [Testing](docs/guides/testing.md): verification and resource safety.

Comments and tests are evidence of behavior; they do not override these guides.

## Before implementation

1. Identify the owning package and read its `AGENTS.md`. In `apps/server` one has the notes of all its packages. `blood map
   <package>` prints what each file has, without the code.
2. For a new or changed API, describe its signatures, refusals, what it needs, how long its state lives and a real caller
   first ([before you build one](docs/guides/api-design.md#before-you-build-one)).
3. Internal APIs are replaced freely, without compatibility layers, and a user workflow may
   change, or occasionally break, when that makes the design simpler. Identify data migrations
   explicitly.
4. Ask before changing package ownership, dependency direction, architectural rules, or
   unresolved product behavior. Do not approve your own exception by editing a guide.

## Non-negotiable boundaries

- A package uses only what its manifest names, and only what is public there. No cycles, and no TypeScript package that
  imports files from inside another one.
- A package owns one subject; the program (`apps/server/server`) puts them together. Storage starts no agents, git writes no
  records, and a page of the window decides nothing that is the server's to decide.
- What touches the world is a service that a function names. State has one owner, which makes it and releases it.
- Never answer an empty list, a default or "gone" for something that could not be found out.
- `apps/api/shapes.json` says what the API is. Change it with the types in `apps/api`, which the server, the window and the phone share.
- The integrations are part of Corvi. Do not add discovery of others, a public plugin SDK or a registry for a feature.
- Do not make anything public for a test, and add no framework for what may come.

## Verification

A fresh checkout or worktree needs `bun run setup` first, and what [installing](docs/manual/install.md) asks for to build.
Then, from the root:

```sh
bun run typecheck
bun run lint
bun run format:check
bun run references
bun run principles --check
bun run test
```

Use `bun run test`, not `bun test`: it builds what is tested, keeps your own files out of it and cleans up what it started.
With names it runs only the files that have one in their path. The whole suite takes a minute or two, longer when Blood's
libraries are not built yet: run it in the background, and read the result in `.test-run-result`, since the exit code of a
wrapped command is not the run's. Report failures and skips honestly.
When you review a change, rely on the checks its author reported: run only the tests that probe something you doubt.

When the change affects the UI, look at it before calling it done
([how](docs/guides/testing.md#looking-at-the-interface)). Judge what you see as a user would, every control named and nothing
cut off, and fix it when it does not read.

To try a real claude or pi inside Corvi, use a kept sandbox root the user has logged in to; never copy
credentials into one ([live agent trials](docs/guides/testing.md#live-agent-trials)).

## Safety

- Tests must use isolated change/config/cache/state paths.
- Never stop processes by name, port, or resemblance to a test process, and never use `pkill`. Only
  explicitly owned resources may be stopped.
- Inspect leftovers with `bun run test:clean`, and scope cleanup to the known run
  ([resource safety](docs/guides/testing.md#resource-safety)). That section also says which temp
  paths are reserved: do not invent `corvi-` names there.
- Do not restart, reinstall, or automate the installed Corvi app to verify a change. Use a
  sandbox (`bun run sandbox:server`).
- Never commit unless explicitly asked.
- Never run `git stash`: every worktree of the repository shares one stash stack, so another session
  can pop your diff. To compare with the base, use a temporary worktree at the base commit and remove it.

## Documentation maintenance

Which document owns what is in the [documentation index](docs/README.md#maintaining-documentation).
Leave out what the code, its types or a command's `--help` already says, and link a rule instead of
repeating it. Do not keep session narratives, finished plans or the history of a change.

A package's `AGENTS.md` is short: what it owns and does not own, what each entrypoint is for,
surprising dependencies, invariants, and verification beyond the commands above.
