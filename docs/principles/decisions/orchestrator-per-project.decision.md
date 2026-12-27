---
summary: "A feedback orchestrator belongs to a project, and picks up only the entries about that project's repositories."
from:
  - id: projects-are-folders
    because: "What an orchestrator must remember then has a place, and its scope is written down."
context: >
  One orchestrator served a whole workspace, whatever its entries were about.
reviewed: 2026-12-27
---

| Decision | Reason and boundary |
| --- | --- |
| An entry is in a project's queue when all its repositories are in the project's list | With only some, the change would work in a repository the project does not name. |
| An entry no project covers is picked up by nobody, and says so | An orchestrator for what is left over would be the workspace's again. |
| The caps, the cooldown and the harness profile stay the workspace's | They bound what one computer and one person can follow, however many projects there are. |
| The pickup is work for an agent of the project, not a kind of agent | Every agent of a project has the same role and tools. Which one picks up is what it was asked. |
| Corvi asks the project's standing agent, an ordinary terminal that is marked, one per project | There is something to start, to show the state of and to type into, without a pane, a notice and a view of its own. |
| The mark is on the terminal session, not in Corvi's list of windows | The session outlives a restart of the server and a lost list. |

The queue is `apps/server/src/orchestrator/server/model.ts`; the agent is
`apps/server/src/projects/server/standing-agent.ts`.
