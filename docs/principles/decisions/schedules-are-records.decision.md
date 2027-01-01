---
summary: "A schedule is a record on the computer that runs it, which names a prompt, a script or a workflow, and is made in the window."
from:
  - id: projects-are-folders
    because: "What repeats outlives every change it leads to, so a schedule is of a project, and what it starts is a file there or in its workspace."
  - id: simplicity
    because: "The times were fields of the file, with the name of one computer in it, and only what has such fields could be started. A record names any file, and is on one computer already."
context: >
  A project can be on several computers, each with a Corvi that runs only while its app does. The computers sleep, so a
  time that passed unseen is normal. An agent that works while nobody looks costs tokens and can open pull requests.
reviewed: 2026-12-31
---

| Decision | Reason and boundary |
| --- | --- |
| The record is beside the other data of the workspace, not in the project's folder | Two computers with the same project would do the same work twice, and cannot see each other's runs. The project's history would also get a commit for every run. A shared project brings no schedules along. |
| It names a file by its key, and holds no text of its own | One text to edit and to approve, also when two schedules start it. Corvi writes the new key when it moves the file. |
| A schedule and the memory of its runs are one record | With two, a look that listed the one before the other was there forgot from when a new schedule counts. |
| Corvi suggests a schedule for one prompt that it ships, and makes none by itself | What runs while nobody looks starts with a click of the user, who reads the text in the dialog. Turning the file off is the way to say no: it needs no memory of its own. |
| A run can begin with a change, and a workflow always does | A workflow is the steps of a change. For a prompt or a script it is a choice: not every task ends in code. |
| The change has the day in its name | An id is never used twice, and Corvi numbers only so many changes of one name. |
| Without a change, the agent decides whether the work needs one, and makes it | Only the agent knows then which repositories it takes. |
| The workflow of a run is the text that was approved | One that is saved between the look and the start would otherwise run unread. |
| The times are those of the computer that runs it | Its clock is the one the user looks at. |
| Every run gets a new agent, or a terminal of its own for a script | Without old context a run is repeatable and never has to wait for other work. What a later run must know goes in the project's files. |
| A run is skipped until the last one is finished: its agent or script, and the changes it made | Changes nobody got to would pile up, and edit the same code. One that failed after it made its change counts too, or every run would leave one behind. |
| Of the times that passed while Corvi was closed, one run is made up for | A laptop that is off on Monday morning would otherwise never run a Monday schedule. |
| A schedule that is new, retimed, turned on or approved counts from that moment | Nobody expects an edit or an approval to start something at once. |
| Whether a run waits for a free slot is the schedule's own setting, off by default | A nightly update can wait, a check at a set time cannot. |
| A run is claimed and marked as done before it is made, and a failure is not tried again | Two servers can share the files. A run that is lost is better than one made twice. |

The record is in `apps/server/schedules/src/memory.blood` and the loop in `looking.blood`; the times are `timing.blood` beside them.
