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
reviewed: 2026-12-27
---

| Decision | Reason and boundary |
| --- | --- |
| The type is not one of the configuration file types | Those are read from workspaces and checkouts, where a schedule would do nothing. |
| The agent decides whether the work needs a change, and makes it | Not every task ends in code, and only the agent knows which repositories it takes. |
| Which agent is the schedule's own field: a new one each run, or the project's standing agent | Without old context a run is repeatable and never has to wait. With it an agent can build on earlier runs. The first is the default. |
| A run for the standing agent waits while that is busy, and does not count its window as unfinished | It shares that agent with other work, so its state says nothing about the last run. |
| A run in the standing agent ends with that agent's turn | What it makes later is other work, which must not hold the schedule up. |
| A run is skipped until the last one is finished: an agent of its own, and the changes it made | Changes nobody got to would pile up, and edit the same code. |
| Of the times that passed while Corvi was closed, one run is made up for | A laptop that is off on Monday morning would otherwise never run a Monday schedule. |
| A schedule that is new, retimed or turned on counts from that moment | Nobody expects an edit to start something. |
| Whether a run waits for a free slot is the schedule's own field, off by default | A nightly update can wait, a check at a set time cannot. |
| A run is claimed and marked as done before it is made, and a failure is not tried again | Two servers can share the files. A run that is lost is better than one made twice. |
| What is remembered of it is kept outside the project's folder | The project's history would get a commit for every run. |

The loop is `apps/server/src/schedules/server/loop.ts`; when a schedule is due is `due.ts` beside it.
