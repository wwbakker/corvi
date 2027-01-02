---
summary: "A Markdown document is read in a View beside its editor, drawn as blocks by the window itself, and fetches nothing."
from:
  - id: joy-and-craft
    because: "A plan is read far more often than it is typed, and prose reads better without its marks."
  - id: simplicity
    because: "One small reader of the Markdown that agents write, in `core`, for documents, plans and backlog entries alike."
context: >
  Agents write most of the documents Corvi shows. Blood's toolkit has no text of several styles, so the words are laid in lines
  by the window.
reviewed: 2026-12-28
---

| Decision | Reason and boundary |
| --- | --- |
| A mode beside the editor, not a preview beside the text or editing in the rendered page | The plan shares the window with a terminal, so there is no room for two columns; one draft and one Save stay as they are. |
| HTML in a document stays text | What an agent wrote cannot pass for a part of Corvi. |
| Switching goes on at the line the reader is at | Reading up to a sentence and then fixing it is why the two are one press apart. |
| Images are links | Showing one would fetch an address the document chose, only because it was opened. |
| Edit until View is chosen, then the last choice | The same rule as Form and Text. |
| No View for scripts | They are `.md` by name; what they hold is code. |
