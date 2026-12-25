# @corvi/change-workflow

Not `@corvi/change-operations`, which creates, provisions and completes changes.

## Owns

A change's own workflow (`<change>/workflow.yaml`: the step graph copied from a template, the
current step, the status and the append-only history), workflow templates
(`*.workflow.yaml`) and workflow steps (`*.step.md`): their
rules, moves, files and the text an agent reads.
The shipped templates and steps live under `builtins/`, and the server reads them there as the
built-in source, by file name (`builtin:plan`).

## Does not own

Phases: a step may name one (`phase`), but moving the change to it on arrival is the server's
(`apps/server/src/change-workflow/routes.ts`). Launching or messaging agents, placeholder
values (the caller passes a `fill`), the file locations of a change or a scope (the server passes
the roots), HTTP, locking, or the canvas.

## Public entrypoints

- `./model`: the file's shape, parsing and serializing
- `./validate`: the one validator, and the ways a step can finish
- `./transitions`: starting a workflow, its moves and its edits
- `./guide`: the text an agent reads
- `./blocks`: expanding and collapsing templates inside templates
- `./discovery`: merging scoped files and resolving a template's references
- `./save-as`: what a save-as writes, for the server and the page tests' fake alike
- `./fields`: the step file's field specs
- `./node`: the built-in directories and file discovery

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
