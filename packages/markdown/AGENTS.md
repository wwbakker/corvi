# @corvi/markdown

## Owns

The Markdown-as-a-document vocabulary the script, prompt, harness-profile, subagent-profile and workflow
step files share: a YAML
frontmatter block and the body below it, parsed totally (`splitFrontmatter`); and the shape a
kind declares its fields in (`FieldSpec`), from which the documentation panel, the form and the
text editor's completion and lint are all built, with the edits that change one field of a file's
text and keep the rest as written (`writeField`, `writeFrontmatterScalars` for a nested scalar, `writeBody`, and `writeYamlKey` and `writeYamlScalars` for a
plain YAML file). And the files' identity and references (`scoped`): a file is its path in its source, named
by its name, its path or a prefixed key; `resolveReference` finds what a reference names (or why
it is ambiguous), `mergeScopedFiles` applies the sources' precedence, and `rewriteReference`
changes one after a move, keeping its form.

## Does not own

The fields a particular document kind knows, its validation, or its rendering. `@corvi/scripts-and-prompts`,
`@corvi/agents` and `@corvi/change-workflow` own their vocabularies (and declare their specs); this package only splits and edits the file.

## Public entrypoints

- `@corvi/markdown/frontmatter`: `splitFrontmatter`, `Frontmatter`
- `@corvi/markdown/fields`: `FieldSpec`, `FieldEntry`, `FieldInput`, `fieldSpecs`, `fieldValues`,
  `fieldChoices`, `frontmatterRange`, `writeField`, `writeFrontmatterScalars`, `writeBody`, `writeYamlKey`, `writeYamlScalars`, `fieldProblems`
- `@corvi/markdown/scoped`: `keyOf`, `nameOf`, `SCOPE_RANK`, `mergeScopedFiles`, `parseReference`,
  `isPrefixedReference`, `resolveReference`, `describeReferenceProblem`, `rewriteReference`

## Dependencies

`yaml`. No Effect, no Node built-ins, no application state.

## Verification

`bun run typecheck`, `bun run lint`, `bun run format:check`, `bun run boundaries`, `bun run test`.
