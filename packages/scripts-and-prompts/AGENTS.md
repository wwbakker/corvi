# @corvi/scripts-and-prompts

## Owns

The scripts and prompts a change runs from its menu: their files, their vocabulary, and their
delivery. A script is a shell command Corvi runs (`<name>.script.md`); a prompt is text it sends to
an agent (`<name>.prompt.md`). The extension is the type: no field says it.

- `./script`: the script file vocabulary — Markdown with YAML frontmatter (`label`, `target`,
  `phases`, `notify`, `keepOpen`, `onCreate`, `enabled`) and the body, the command — parsed pure
  and total: a file is one `Script` or a list of reasons it is not. `notify` is `true`, `false` or
  `on-failure` (only a failed run calls you, and its window stays; a success closes without a
  word — Corvi's own `.corvi/scripts/setup.script.md` uses it); an absent `keepOpen` follows
  `notify: true` only.
- `./prompt`: the prompt file vocabulary (`label`, `target`, `start`, `submit`, `phases`,
  `enabled`) and the body, the text — parsed the same way into one `Prompt`.
- `./fields`: each vocabulary's field specs (`@corvi/markdown/fields`) — what each field is for,
  the input it takes, what an absent one means — read by the docs panel, the form and the text
  editor's completion and lint (each table is keyed by its type's fields and its possible values
  come from the contracts schemas, so none of it can drift).
- `./render`: the one placeholder engine (`{id}`, `{title}`, `{branch}`, `{plan}`, `{state}`,
  `{dir}`, `{repos}`, `{checkout}`, `{prompt}`), plain for prompts and shell-escaped for scripts.
  Subagent bodies and workflow text are filled by it too.
- `./discovery`: scope precedence by path (repository > workspace > built-in) and keys
  (`repository:orders-api:checks/test`), per type: a `setup` script and a `setup` prompt are two
  files.
- `./deliver`: window selection (the window you are on when it is of the right kind, else the
  leftmost of the right kind) and delivery over `@corvi/terminals`' `Sessions`.
- `./node`: where the shipped `builtins/*.prompt.md` live (real files in the same format as user
  files), which the server reads there as the built-in source, by file name (`builtin:brief`).

## Does not own

Terminal/session mechanics (`@corvi/terminals`), which windows are agent windows (the app's
presenters say; candidates arrive tagged), the change lifecycle, HTTP, or the UI. Discovery reads
what is on disk at request time and never writes these files — they are files the file API writes
like any other (`apps/server/src/config-files/`). Scripts and prompts are not handed to harnesses
(no slash commands): Corvi runs them itself.

## Public entrypoints

- `@corvi/scripts-and-prompts/script`: `Script`, `ScriptNotify`, `parseScriptFile`, `InvalidFile`
- `@corvi/scripts-and-prompts/prompt`: `Prompt`, `parsePromptFile`
- `@corvi/scripts-and-prompts/fields`: `scriptFields`, `promptFields`
- `@corvi/scripts-and-prompts/render`: `renderTemplate`, `shellQuote`, `TemplateFacts`, `RenderMode`
- `@corvi/scripts-and-prompts/discovery`: `mergeScriptFiles`, `mergePromptFiles`, `findIn`,
  `keyOf`, the file and discovery types
- `@corvi/scripts-and-prompts/deliver`: `deliverScript`, `deliverPrompt`, `selectTargetWindow`,
  `RunSessions`, `CandidateWindow`, `Delivery`, `DeliveryFailure` (`NoWindowToRunIn`,
  `WrongWindowKind`)
- `@corvi/scripts-and-prompts/node`: `builtinScriptsAndPromptsDir` (the server reads the scopes'
  folders itself)

## Dependencies

`@corvi/contracts` (the wire vocabulary), `@corvi/markdown` (frontmatter, fields, scopes),
`@corvi/terminals` (the `Sessions` delivery runs over), `effect`. Node access stays in `./node`.

## Verification

`bun run typecheck`, `bun run lint`, `bun run boundaries`, `bun run test` (the package's unit
tests live in `test/` here; the terminal behaviour is exercised in
`apps/server/test/scriptAndPromptDelivery.test.ts`).
