---
summary: "A schedule is a `.schedule.md` file in a project's folder, and each run of it gives its text to an agent of the project."
from:
  - id: projects-are-folders
    because: "What repeats outlives every change it leads to, and a project is where such things are kept."
  - id: simplicity
    because: "A run is then an ordinary agent in an ordinary terminal, which makes ordinary changes."
context: >
  Corvi's server runs only while the app does, on a computer that sleeps, so a time that passed unseen is
  normal. An agent that works while nobody looks costs tokens and can open pull requests.
reviewed: 2026-12-29
---

| Decision | Reason and boundary |
| --- | --- |
| The type is not one of the configuration file types | Those are read from workspaces and checkouts, where a schedule would do nothing. |
| The agent decides whether the work needs a change, and makes it | Not every task ends in code, and only the agent knows which repositories it takes. |
| Every run gets a new agent | Without old context a run is repeatable and never has to wait for other work. What a later run must know goes in the project's files. |
| A run is skipped until the last one is finished: an agent of its own, and the changes it made | Changes nobody got to would pile up, and edit the same code. |
| Of the times that passed while Corvi was closed, one run is made up for | A laptop that is off on Monday morning would otherwise never run a Monday schedule. |
| A schedule that is new, retimed or turned on counts from that moment | Nobody expects an edit to start something. |
| Whether a run waits for a free slot is the schedule's own field, off by default | A nightly update can wait, a check at a set time cannot. |
| A run is claimed and marked as done before it is made, and a failure is not tried again | Two servers can share the files. A run that is lost is better than one made twice. |
| What is remembered of it is kept outside the project's folder | The project's history would get a commit for every run. |

The loop is `apps/server/schedules/src/looking.blood`; the times are `timing.blood` beside it.
