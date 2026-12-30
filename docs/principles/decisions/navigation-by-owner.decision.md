---
summary: "The column is a tree of workspaces, their open projects and those projects' changes, and each has a page with all that is its own."
from:
  - id: joy-and-craft
    because: "What waits for you is seen at the work it belongs to, and one click leads there."
  - id: simplicity
    because: "One tree replaces three entries, a list and a filter that had to be set."
  - id: projects-are-folders
    because: "A change names its project and a project its workspace, so the tree is there already."
context: >
  The column was by kind of thing: one page had the projects, the workspaces and their files with the terminals of all projects
  over it, another the changes, and a menu filtered some pages and not others. Nobody could see whose a terminal, a schedule or a
  question was.
reviewed: 2026-12-31
---

| Decision | Reason and boundary |
| --- | --- |
| A project's page is built like a change's: its terminals as tabs, a view beside them | What you learned at one works at the other. A workspace has no terminals, so its page has only views. |
| Folding and closing take the place of a filter | A filter hides work and does not say so. What is folded still counts what waits in it. |
| Two numbers: what is stopped until you act, and open questions | An agent goes on with its recommendation after a question, so that can wait. Unfolded, a project counts only its own: its changes show theirs. |
| **No project** is a row like a project's, in every workspace, with an arrow and a **+**, but nowhere to go | A change without a project is begun and folded like any other. It has no page, because there is nothing to say of no project. |
| Nothing in the tree is indented | The column is narrow, and a name that is cut off says less than a step to the right. An arrow, a coloured bar and the weight of a name say what a row is. |
| A workspace's page lists no workflows, prompts or profiles apart | They are under its **Files**, with the same editors. |
| Questions, Feedback, Events and Change archive are about everything, and name the project | They are where you look for something of which you do not know whose it is. |
| **Files** of a project has those of its workspace too | Together they are what its agents can use. A change to a shared one is for every project, and the page says so. |
| Files go to another project by **Copy to…**, and no longer by cut and paste | Each page has its own tree. A move is a copy, and then deleting the original. |
| The phone app has the same tree, with the same names, order and counts | You find work there where you left it here. The rules are written twice, because the app builds from the types of the API alone; one file of answers holds both to the same tree. |
| A new change starts in the project whose **+** it was, or the one used last | Without a project is a choice, and never what happens by itself while there is an open one. |

## Rules

- [The interface: navigation](../../manual/interface.md#navigation)
