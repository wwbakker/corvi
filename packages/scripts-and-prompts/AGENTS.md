# @corvi/scripts-and-prompts

## Owns

The scripts and prompts a change runs from its menu: their files, their vocabulary, and their
delivery. The extension is the type: no field says it.

- `./script`, `./prompt`: each file's vocabulary, parsed totally: a file is one `Script` or `Prompt`, or
  a list of reasons it is not
- `./fields`: their field specs, read by the docs panel, the form and the text editor
- `./render`: the one placeholder engine, plain for prompts and shell-escaped for scripts. Subagent
  bodies and workflow text are filled by it too
- `./discovery`: scope precedence by path (repository > workspace > built-in), per type: a `setup`
  script and a `setup` prompt are two files
- `./deliver`: choosing the window (the one you are on when it is of the right kind, else the leftmost
  that is) and delivering over `@corvi/terminals`' sessions
- `./node`: where the shipped files live

## Does not own

Terminal/session mechanics (`@corvi/terminals`), which windows are agent windows (the app's
presenters say; candidates arrive tagged), the change lifecycle, HTTP, or the UI. Discovery reads
what is on disk at request time and never writes these files — they are files the file API writes
like any other (`apps/server/src/config-files/`). Scripts and prompts are not handed to harnesses
(no slash commands): Corvi runs them itself.

## Verification

The terminal behaviour is exercised in `apps/server/test/scriptAndPromptDelivery.test.ts`.
