---
summary: "A copy is compared with its built-in in the editor: one text, the copy's, with the built-in's lines above each difference and a button that takes them."
from:
  - id: joy-and-craft
    because: "The question behind comparing is what to take from the new built-in; the answer is one press beside the line, not a retyping from another page."
  - id: simplicity
    because: "The comparison edits the same draft and is saved by the same Save as the editor: there is no second state, and no merge to finish."
context: >
  A copy of a built-in never receives a later version's text. Corvi's editor is CodeMirror, whose
  merge package draws a comparison inside one editor.
reviewed: 2026-12-20
---

| Decision | Reason and boundary |
| --- | --- |
| One text, not two side by side | The editor's pane is beside the file tree and narrows with the window; two columns of prose would each wrap to a few words. |
| Two texts, not three | Corvi does not record which version a copy was made from, so it cannot tell your change from the built-in's. Recording it is a change to the files, for when two prove too few. |
| `@codemirror/merge`, not our own | It computes the differences as the text is typed, inside the editor Corvi already has. |

## Rules

- [Configuration: the Configuration view](../../manual/configuration.md#the-configuration-view)
