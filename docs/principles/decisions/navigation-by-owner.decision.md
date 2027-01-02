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
| **Projectless** is a row like a project's, but nowhere to go, and only while a change or an idea is in none | Such a change folds like any other. There is nothing to say of no project, so it has no page, and nothing to show when it is empty. |
| A workspace has a dotted line around all that is in it, and a project with its changes in sight has room under it | You see where one ends and the next begins without reading. Folded and empty projects stay close together, so that many of them fit. The room goes by what is above it alone, so that folding moves nothing above what you fold. |
| A project without active changes, and a workspace with nothing in it, have no arrow, once that is known | An arrow that shows nothing seems broken, and a line that says "none" under each quiet project makes the column long. Until it was read it is not called empty. |
| A workspace that cannot be reached is grey, with its icon and the word for it | It is not there to work in now, and you have nothing to do about it in the column: yellow would say that it waits for you. |
| Projects and changes are a small step in from their workspace, and changes no further than projects | The column is narrow, and a name that is cut off says less than a step to the right. |
| A workspace is a tree, a project a nest and a change an egg, in the column, on their pages and on the phone | The three are told apart without reading, and a page says what it is of. They are the raven's. |
| A change's bar and step have one colour in every list and header: yellow when it waits for you, blue while its workflow goes on, green when that ended, grey without one | What you have to do stands out, and the colour says nothing of which step it is: its name does. The drawing of a workflow is of its steps, so the one that is worked on is green there. |
| A workspace's page lists no workflows, prompts or profiles apart | They are under its **Files**, with the same editors. |
| Events and Change archive are about everything, and name the project | They are where you look for something of which you do not know whose it is. An entry of a backlog always has a project, so its list is [on the page of that](backlog-opens-the-project.decision.md). |
| **Files** of a project has those of its workspace too | Together they are what its agents can use. A change to a shared one is for every project, and the page says so. |
| The examples are last in **Files** of a project and of a workspace, and never in the list of a project's settings | They are there [to copy from](built-ins-are-copied-in.decision.md), into either. That list is of what counts in the project. |
| Files go to another project by **Copy to…**, and no longer by cut and paste | Each page has its own tree. A move is a copy, and then deleting the original. |
| The phone app has the same tree, with the same names, order, counts and look | You find work there where you left it here. The rules are written twice, because the app builds from the types of the API, the icons and the theme alone; one file of answers holds both to the same tree. Its rows are higher, for a finger, and it leaves out how the builds do, which takes a question for each change. |
| The **+** is on the workspace, and starts in the project used last there | One on every project was a column of buttons, of which you need one. Without a project is a choice, and never what happens by itself while there is an open one. |

## Rules

- [The interface: navigation](../../manual/interface.md#navigation)
