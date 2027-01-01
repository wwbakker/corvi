---
summary: "A graph is a script in the user's configuration that reads records and prints results; Corvi has no language for questions."
from:
  - id: simplicity
    because: "Two formats of lines are all there is to learn and to keep. A language, a store or a library of ours would each grow with every question."
  - id: typed-configuration-files
    because: "It is one more file with a type, so writing, sharing, copying and turning off work as for the others."
context: >
  The questions differ for each project, and an agent can write a script for one in a minute.
reviewed: 2026-12-30
---

| Decision | Reason and boundary |
| --- | --- |
| The page ranks commands and jobs, and [shows what the work takes](costs-are-one-table.decision.md), without any script | The first questions are the same for everybody, and they should not need an approval or `jq`. What can be picked there is a fixed list. |
| A script reads its records on its input and prints a line for each point | Every language can do that, and it can be tried in a terminal. |
| It gets the records of one project and its own period | It cannot show another project's work by mistake. |
| It counts in a project and a workspace, and not in a checkout | Each change could have another version of it, and one graph has one. |
| What it prints is right as a whole, or the page says which line is not | Half of a graph is another graph. |

This is no way to extend Corvi: nothing is loaded into it, as with scripts and prompts. It is a program that runs as the user, so it
needs [an approval](approve-what-runs-by-itself.decision.md).
