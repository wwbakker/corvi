# @corvi/markdown

## Owns

What every typed configuration file shares:

- `./frontmatter`: splitting a file into YAML frontmatter and body, totally
- `./fields`: the shape a kind declares its fields in (`FieldSpec`), from which the documentation
  panel, the form and the text editor's completion and lint are built, and edits of one field that keep
  the rest of the file as written
- `./scoped`: a file's identity (its path in its source), what a reference names or why it is
  ambiguous, the sources' precedence, and rewriting a reference after a move

## Does not own

The fields a particular document kind knows, its validation, or its rendering. `@corvi/scripts-and-prompts`,
`@corvi/agents` and `@corvi/change-workflow` own their vocabularies (and declare their specs); this package only splits and edits the file.

## Dependencies

`yaml`. No Effect, no Node built-ins, no application state.
