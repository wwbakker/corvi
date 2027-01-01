---
summary: "An entry of feedback names the project it is for, and a new one has to."
from:
  - id: projects-are-folders
    because: "The link is then written down in the entry, as a change has it, and the same for everybody who looks."
  - id: joy-and-craft
    because: "The project you pick can fill in its one repository, and the window starts on the one you are in."
context: >
  An entry had only repositories, and its project was worked out from those at each look. Two projects with the same repository shared their
  entries, one without repositories was nobody's, and a change that the user made of an entry was in no project.
reviewed: 2027-01-01
---

| Decision | Reason and boundary |
| --- | --- |
| A new entry without a project is refused, unless its change or its repositories lead to one open project | An entry that is nobody's is picked up by nobody. Guessing between two would hide it in the wrong one. |
| The refusal names the open projects | An agent can then do the same call again with one of them. |
| The project can be changed and not taken out | There is always one to move it to. |
| Old entries got a project once, by a migration, and the rest stay without | They can still be read, edited and made into a change. Only the mark for pickup needs a project. |
| The one repository of a project is filled in, and of several none | With several only the writer knows which. What they chose themselves is never replaced. |

`apps/server/feedback/src/projects.blood` finds the project; the window's side is `apps/window/app/src/feedback`.
