---
summary: "A copy is compared with its built-in in the editor, unified or side by side as the user chooses, with a button at each difference that takes the built-in's lines."
from:
  - id: joy-and-craft
    because: "The question behind comparing is what to take from the new built-in; the answer is one press beside the line, not a retyping from another page."
  - id: simplicity
    because: "The comparison edits the same draft and is saved by the same Save as the editor: there is no second state, and no merge to finish."
context: >
  A copy of a built-in never receives a later version's text. The editor is Corvi's own and can show rows that
  are not of its text, so the comparison is the editor with the built-in's lines between yours.
reviewed: 2026-12-31
---

| Decision | Reason and boundary |
| --- | --- |
| Unified first, side by side one press away | The pane is beside the file tree and narrows with the window, where two columns of prose wrap to a few words; with room, two whole texts read more easily. The choice is remembered, and both edit the one draft. |
| Two texts, not three | Corvi does not record which version a copy was made from, so it cannot tell your change from the built-in's. Recording it is a change to the files, for when two prove too few. |
| Lines are taken and typed in the comparison | It is the file's own editor. Taking some is a change of the draft like any other, with the same undo and the same Save. |
| The whole file is shown, and not only around the differences | You can type anywhere in it. It opens at the first difference, and two buttons go to the one before and after. |

## Rules

- [Configuration: the built-in files](../../manual/configuration.md#the-built-in-files)
