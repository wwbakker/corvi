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
| Its pane is not one of the project's terminal tabs | It is started, stopped and prompted by Corvi, and there is one. |

The queue is `apps/server/src/orchestrator/server/model.ts`; the pane is `pane.ts` beside it.
