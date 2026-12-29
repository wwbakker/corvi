---
summary: "A schedule is a prompt or a script in a project's folder with a `cron`, and with the name of the one computer that runs it."
from:
  - id: projects-are-folders
    because: "What repeats outlives every change it leads to, and a project is where such things are kept."
  - id: simplicity
    because: "A schedule was a prompt with a time, in a type of file of its own. Now it is that prompt."
context: >
  A project can be on several computers, each with a Corvi that runs only while its app does. The computers sleep, so a
  time that passed unseen is normal. An agent that works while nobody looks costs tokens and can open pull requests.
reviewed: 2026-12-29
---

| Decision | Reason and boundary |
| --- | --- |
| `cronRunner` names one computer, and without it nothing runs by itself | Two computers with the same project would do the same work twice, and cannot see each other's runs. |
| The name is made once, with a random end, and kept in the config file | Two laptops of one kind are called the same. A person can change it. |
| `cron` counts in a project only, and is marked as a mistake elsewhere | In a workspace or a checkout there is no folder and no history for its runs. |
| The times are those of the computer that runs it | There is one such computer, and its clock is the one the user looks at. |
| The agent decides whether the work needs a change, and makes it | Not every task ends in code, and only the agent knows which repositories it takes. |
| Every run gets a new agent, or a terminal of its own for a script | Without old context a run is repeatable and never has to wait for other work. What a later run must know goes in the project's files. |
| A run is skipped until the last one is finished: its agent or script, and the changes it made | Changes nobody got to would pile up, and edit the same code. |
| Of the times that passed while Corvi was closed, one run is made up for | A laptop that is off on Monday morning would otherwise never run a Monday schedule. |
| A schedule that is new, retimed, turned on or approved counts from that moment | Nobody expects an edit or an approval to start something at once. |
| Whether a run waits for a free slot is the schedule's own field, off by default | A nightly update can wait, a check at a set time cannot. |
| A run is claimed and marked as done before it is made, and a failure is not tried again | Two servers can share the files. A run that is lost is better than one made twice. |
| What is remembered of it is kept outside the project's folder | The project's history would get a commit for every run. |

The loop is `apps/server/schedules/src/looking.blood`; the times are `timing.blood` beside it.
