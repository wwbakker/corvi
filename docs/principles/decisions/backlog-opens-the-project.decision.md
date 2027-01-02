---
summary: "A project opens at its backlog, which lists its own entries and nobody else's."
from:
  - id: joy-and-craft
    because: "What there is to do is the first thing you see, without a click or a filter to set."
  - id: navigation-by-owner
    because: "An entry has a project, so it is found where everything else of that project is."
context: >
  Feedback was one page in the column for all projects, with a menu to narrow it to one. The view of that name on a project had only
  the pickup, and a button that led to the page. It was called feedback, while most of it was work that somebody planned.
reviewed: 2027-01-02
---

| Decision | Reason and boundary |
| --- | --- |
| It is called the backlog everywhere: on screen, in `corvi backlog`, in the tools, the API, the files and the code | Two words for one thing have to be learned by every agent and reader. What is on disk was renamed [once](migrations-not-shims.decision.md), and the old words are not understood any more. |
| A project opens at it the first time, and then at the view you left | The first look is at what there is to do. Coming back from a change, you go on with what you did. |
| There is no list over all projects | You work on one project at a time. To look for an entry of which you do not know the project, `corvi backlog list --search` goes through a workspace. |
| What narrows the list goes when you look at another project | A filter of another list hides work and does not say so. |
| Entries in no project are behind a menu that is there only while a workspace has any | They are from before an entry had to name one, and have to be found to be given one. |
| A list that could not be read says so, and never that it is empty | Nobody looks further for entries after "No open entries". |
| An open entry stays open on its project, with its edits, and another does not open over edits that are out of sight | They would be lost without anybody seeing it. |
| The state of the pickup is asked for every five seconds only while you use the window, and else each minute | A project opens at this view, so it can be on screen all day. |

The window's side is `apps/window/app/src/backlog`.
