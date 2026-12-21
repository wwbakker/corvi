# @corvi/agents

## Owns

Corvi-facing agent vocabulary and models: subagent profiles and instances, harness profiles,
scoped discovery, chain resolution, and the harness contract every harness's implementation
fulfils. It names no harness. Pure modules are browser-safe; OS access stays behind `src/node/**`.

## Does not own

Terminal mechanics (that is `@corvi/terminals`), server wiring or HTTP (apps/server), the
browser page (apps/web), or an agent's SDK types. Any one harness's implementation (each is its
integration's, `@corvi/<harness>-harness`), and the list of them (the server's registry). A harness
profile's fields are the contract; a harness's generator writes the files, the server decides when.

## Public entrypoints

- `./subagent-profile`, `./harness-profile`, their `-discovery` modules, `./fields` and
  `./harness-profile-fields`: the two profile kinds, finding their files, and their field specs
- `./harness`, `./instance`, `./presenter`, `./transcripts`: what every harness shares
- `./harnesses`: the harness contract (`HarnessImplementation`) and the registry built from a list of
  implementations
- `./skills`: what a `SKILL.md` must say, and which skills a pane gets
- `./environment-generation`, `./paths`: what a harness with a generated environment shares
- `./node`: profile readers, the instance store, transcripts, skills delivery and file helpers

## Adding a harness

A harness lives in its own integration, beside the code that runs inside its program:

- `integrations/<id>/harness/` is the package `@corvi/<id>-harness` (in `architecture.json`, depending
  on `@corvi/agents` and `@corvi/contracts`). Its `./node` entrypoint exports one
  `HarnessImplementation`; pure modules sit in `src/`, Node ones in `src/node/`, tests in `test/`.
- Its built-in profiles are `profiles/<id>.harness.md` (and any others it ships), named by the
  implementation's `builtinProfiles`.
- Add it to `HARNESSES` in `apps/server/src/harnesses/registry.ts` and to the server's
  dependencies.

Nothing else names it: `bun run boundaries` fails on a harness id or program named in code
anywhere else in `apps/*` or `packages/*` `src/` (`scripts/harness-names.ts`). A member a harness
does not have is said (`resume: "none"`, `transcripts: "none"`, `efforts: "none"`), not left out.
A harness that takes Corvi's skills declares `skills` (whether it can hide its own, and any file
the pane's skills folder needs for it) and reads the folder from `PaneContext.skillsDir`, or its
generated environment from `GenerateOptions.corviSkills`; `skills.ownFolders` says where its own
skills are, for "Import skill…".
The test harness in `test/support/echoHarness.ts` is the smallest complete one.

The server's registry is the only application source that imports a harness package (tests may).

## Invariants

- A built-in harness profile (`profiles/*.harness.md`) is a chain end.
- Parsing is pure and total; discovery skips a malformed file with its reasons.
- The shipped subagent profiles, and each harness's built-in profiles, are read where they ship, as the built-in source, by
  file name (`builtin:reviewer`).
- A harness profile's chain ends at a built-in. A workspace's file of a built-in's id hides it and,
  without a base, is based on it; a repository's file of one is refused. Any other file without a base
  is based on the default harness's built-in profile.
- A harness id parses as any non-empty string: which harnesses there are is the registry's, and
  discovery reports a chain on a harness it does not have (`unknown-harness`).
- `harness:` names the program; `basedOnHarnessProfile:` names the profile. One key, one meaning.
- `enabled` belongs to the file, never the chain: a harness profile turned off still resolves as a
  base, and discovery keeps off files (they still shadow their id); offering is the caller's.
- The generated plan is the single answer the launch writes and the page shows; names and
  paths resolve against the base agent directory and `~/.agents/skills`.
- Writes are atomic per file and symlinks are swapped by rename.
- A harness's copied transcripts read without its store (`transcripts.copies`), so an archive
  stays readable on a machine where that harness is no longer used.
