---
summary: "An orchestrator of the backlog belongs to a project, and picks up only the entries of that project."
from:
  - id: projects-are-folders
    because: "What an orchestrator must remember then has a place, and its scope is written down."
context: >
  One orchestrator served a whole workspace, whatever its entries were about.
reviewed: 2027-01-01
---

| Decision | Reason and boundary |
| --- | --- |
| An entry is in the queue of the [project that it names](backlog-entries-name-their-project.decision.md), whatever its repositories are | Whoever wrote it knows what it is for. Two projects with the same repository shared their entries. |
| An entry that names no project is picked up by nobody, and says so | An orchestrator for what is left over would be the workspace's again. |
| The caps and the cooldown stay the workspace's | They bound what one computer and one person can follow, however many projects there are. |
| The pickup is work for an agent of the project, not a kind of agent | Every agent of a project has the same role and tools. Which one picks up is what it was asked. |
| What it is asked is the prompt `orchestrator` of the project or its workspace, and Start refuses without one | It is a text like any other that an agent is told: yours to read and edit, and for a schedule to start. How it is done stays with the tool, which an update renews. |
| The prompt names no program, and picking it in the menu opens the user's default agent, as Start and a schedule do | A command in the file would pass by the harness profiles, and be another agent than Start opens. |
| Starting the pickup opens a new, ordinary agent, and no terminal is marked | A marked one needed exceptions in notices, powering down, schedules and settings, for what any agent does when it is asked. |
| Nothing keeps two agents of a project from picking up at once | An entry is started once, whoever asks for it, and the caps count changes and not agents. |

The queue is `apps/server/orchestrator/src/tally.blood`; the agent is `pickup.blood` beside it.
