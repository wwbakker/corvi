# @corvi/actions

## Owns

The named actions a change runs from the terminal page: their files, their vocabulary, and
their delivery.

- `./model`: the action file vocabulary — Markdown with YAML frontmatter (`label`, `kind`,
  `target`, `start`, `submit`, `phases`, `notify`, `keepOpen`, `onCreate`, `enabled`) and the
  body — parsed pure and total: a file is one `Action` or a list of reasons it is not.
  `notify` is `true`, `false` or `on-failure` (only a failed run calls you, and its window stays;
  a success closes without a word — Corvi's own `.corvi/actions/setup.script.md` uses it); an absent
  `keepOpen` follows `notify: true` only.
- `./fields`: that vocabulary's field specs (`@corvi/markdown/fields`) — what each field is for,
  the input it takes, what an absent one means — read by the docs panel, the form and the text
  editor's completion and lint (its entries are keyed by `./model`'s `Action` fields and its
  possible values come from the contracts schemas, so none of it can drift).
- `./render`: the one placeholder engine (`{id}`, `{title}`, `{branch}`, `{plan}`, `{state}`,
  `{dir}`, `{repos}`, `{checkout}`, `{prompt}`), plain for prompts and shell-escaped for commands. This absorbed
  `@corvi/agents/prompt`'s `fillBriefing`.
- `./discovery`: scope precedence by path (repository > workspace > global > built-in) and keys
  (`repository:orders-api:checks/test`). An action is `<name>.script.md` (a command) or
  `<name>.prompt.md` (a prompt): the extension is its kind.
- `./deliver`: window selection (the window you are on when it is of the right kind, else the
  leftmost of the right kind) and delivery over `@corvi/terminals`' `Sessions`.
- `./node`: where the shipped
  `builtins/*.script.md` and `*.prompt.md` live (real files in the same format as user files). Discovery does not read
  them: the server copies them into the global folder once (`apps/server/src/settings/server/builtinCopies.ts`).
  Changing a shipped file means appending its new hash to `SHIPPED_TEXTS`
  (`apps/server/src/settings/server/shippedTexts.ts`), so untouched copies are updated.

## Does not own

Terminal/session mechanics (`@corvi/terminals`), which windows are agent windows (the app's
presenters say; candidates arrive tagged), the change lifecycle, HTTP, or the UI. Discovery
reads what is on disk at request time and never writes action files — they are files the file API
writes like any other (`apps/server/src/config-files/`).

## Public entrypoints

- `@corvi/actions/model`: `Action`, `ActionNotify`, `parseActionFile`, `splitFrontmatter`, `InvalidActionFile`
- `@corvi/actions/fields`: `actionFields`
- `@corvi/actions/render`: `renderActionBody`, `shellQuote`, `ActionFacts`, `RenderMode`
- `@corvi/actions/discovery`: `mergeActionFiles`, `keyOf`, the file and discovery types
- `@corvi/actions/deliver`: `deliverAction`, `selectTargetWindow`, `CandidateWindow`, `Delivery`,
  `DeliveryFailure` (`NoWindowForAction`, `WrongWindowKind`)
- `@corvi/actions/node`: `builtinActionsDir` (the server reads the scopes' folders itself)

## Dependencies

`@corvi/contracts` (the wire vocabulary), `@corvi/terminals` (the `Sessions` delivery runs
over), `yaml` (frontmatter), `effect`. Node access stays in `./node`.

## Verification

`bun run typecheck`, `bun run lint`, `bun run boundaries`, `bun run test` (the package's unit
tests live in `test/` here; the terminal behaviour is exercised in `tests/integration/e2e/terminal/terminal.test.ts`).
