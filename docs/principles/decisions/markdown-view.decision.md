---
summary: "A Markdown document is read in a View beside its editor, drawn from the editor's own parse tree as elements, never as HTML, and fetching nothing."
from:
  - id: joy-and-craft
    because: "A plan is read far more often than it is typed, and prose reads better without its marks."
  - id: simplicity
    because: "The parser is already in the page for the editor's colors: one reading of Markdown, no renderer to add and no sanitizer to trust."
context: >
  Agents write most of the documents Corvi shows. The editor is CodeMirror, whose Markdown grammar
  covers GitHub's.
reviewed: 2026-12-21
---

| Decision | Reason and boundary |
| --- | --- |
| A mode beside the editor, not a preview beside the text or editing in the rendered page | The plan shares the window with a terminal, so there is no room for two columns; one draft and one Save stay as they are. |
| Drawn from the parse tree as elements | A document's HTML stays text, so what an agent wrote cannot become markup or script of the page. |
| Switching goes on at the line the reader is at | Reading up to a sentence and then fixing it is why the two are one press apart. Inside one long block it is the block's first line. |
| Images are links | Showing one would fetch an address the document chose, only because it was opened. |
| Edit until View is chosen, then the last choice | The same rule as Form and Text. |
| No View for scripts and container profiles | They are `.md` by name; what they hold is code. |
