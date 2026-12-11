# @corvi/change-workflow

Named `change-workflow` beside the older `@corvi/workflows` (create/provision/complete); renaming
that package is a separate change.

## Owns

A change's own workflow (`<change>/workflow.yaml`: the step graph copied from a template, the
current step, the status and the append-only history), workflow templates
(`workflow-templates/<id>.yaml`) and workflow steps (`workflow-steps/<id>.md`): parsing and
serializing them, resolving a template's step references (`resolveTemplate`), writing out the
templates inside a template (`expandBlocks`) and folding them back (`collapseBlocks`), the one structural
validator, the moves and edits (`applyWorkflowOperation`),
the text an agent reads (`renderWorkflowOverview`, `renderWorkflowStep`), discovering the files
across scopes (repository › workspace › global), and what saving a change's workflow as a template,
or one step as a step file, writes (which step files and templates the saved one points to).
The shipped templates and steps live under `builtins/`; the server copies them into the global folder once (`builtinsCopied`, in
`apps/server/src/settings/server/builtinCopies.ts`) and discovery never reads them from there.
Changing a shipped file means appending its new hash to `SHIPPED_TEXTS`
(`apps/server/src/settings/server/shippedTexts.ts`), so untouched copies are updated. A
legacy `builtin:<id>` key resolves to the file of that id.

## Does not own

Phases: a step may name one (`phase`), but moving the change to it on arrival is the server's
(`apps/server/src/change-workflow/routes.ts`). Launching or messaging agents, placeholder
values (the caller passes a `fill`), the file locations of a change or a scope (the server passes
the roots), HTTP, locking, or the canvas.

## Public entrypoints

- `@corvi/change-workflow/model`: parse/serialize, `WORKFLOW_FILE`, `STEP_ID`, defaults.
- `@corvi/change-workflow/validate`: `validateDefinition`, `validateChangeWorkflow`, `edgesFrom`,
  and the ways a step can finish (`waysOf`, `outcomesOf`, `onlyWay`).
- `@corvi/change-workflow/transitions`: `startWorkflow`, `startWithout`, `applyWorkflowOperation`,
  `replaceWorkflow`, `freshStepId`.
- `@corvi/change-workflow/guide`: the overview and current-step text.
- `@corvi/change-workflow/blocks`: expanding and collapsing blocks, a workflow's endings
  (`endingsOf`), and the blocks around a step (`blocksAround`, `qualifiedLabelOf`).
- `@corvi/change-workflow/discovery`: merging scoped files by key or id, resolving a template's
  references (`resolveTemplate`, `checkTemplateText` with lookups; `makeTemplateResolver` for
  templates inside templates, which also finds one that contains itself) and telling whether a
  workflow's step still matches its step file (`matchesStepFile`).
- `@corvi/change-workflow/save-as`: what a save-as writes, for the server and the page tests' fake
  alike — the template a change's workflow is saved as (`templateOfWorkflow`), a step's step file
  (`stepFileOfStep`), the key of the file written (`savedKey`), whether listed step files already
  hold the one a step save writes (`stepFileTaken`) and the refusal then (`stepFileExistsMessage`),
  and the step remembering the file it was saved as (`withStepFile`). Listing and writing the files
  stay the caller's.
- `@corvi/change-workflow/fields`: the workflow step file's field specs (`workflowStepFields`).
- `@corvi/change-workflow/node`: the built-in directories and file discovery (`node:*` only here).

## Dependencies

`@corvi/contracts`, `@corvi/markdown`, `effect`, `yaml`. `node:*` imports live only under
`src/node/`.

## Invariants

- Every surface (page, CLI, MCP, a hand-edited file) goes through the same validator; a change's
  workflow that cannot be followed is never written. A template is checked for structure when it
  is written; whether its step references resolve depends on the scopes a change sees, so that is
  checked at discovery, which skips it with the reason (and attaching it by name gives that reason).
- The history is append-only: a whole-file replace keeps the previous history when the new text
  leaves it out, and the current step cannot be removed.
- A user step is finished only `by: "user"`; a halt makes arriving set `waiting`, and only
  `proceed` (or turning that halt off, or a jump) releases it. Jumps ignore halts.
- A step lists its `outcomes`; an edge says where one leads (`waysOf`). Without `to` it ends the
  workflow; with several edges out of a step each has a distinct outcome, and one unnamed edge takes
  them all. An outcome without an edge is a warning and cannot be finished with: never an ending. A
  step that lists none has what its edges name, and ends the workflow when it has no edge.
- A step's `step` names a workflow step file. In a template it is a reference: the file holds only
  `id`, `step` and `position`, and discovery fills the rest from the step file (a template whose
  reference does not resolve is skipped). In a change's workflow it only records where the copy
  came from: the change's file is always the whole copy, so editing it changes that change alone.
- A step's `workflow` (a block) exists only in a template. A change's workflow holds that template's
  steps, flat, with ids under the block's and `block` naming their entry in `blocks`: the pointer,
  the history and the moves know nothing of blocks.
- A block is folded back into a reference only when expanding the folded graph gives the same one.

## Verification

`bun run typecheck`, `bun run lint`, `bun run boundaries`, `bun run test`
(`packages/change-workflow/test`, `tests/integration/app/workflow.test.ts`).
