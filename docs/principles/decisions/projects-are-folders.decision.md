---
summary: "What outlives a change lives in a project: a folder of plain files that belongs to a workspace, with `PROJECT.md` as its only record."
from:
  - id: plain-files-on-disk
    because: "A person and an agent then read and edit it with the tools they have."
  - id: simplicity
    because: "One place for everything long-lived replaces a folder and a page per feature."
context: >
  The orchestrator had an empty folder of its own, and the improvement loop and prompts on a schedule were
  about to need one each.
reviewed: 2026-12-27
---

| Decision | Reason and boundary |
| --- | --- |
| The folder is the project; `PROJECT.md` in it is the record | There is no index to fall out of step. A folder made by hand with a `PROJECT.md` is a project too. |
| The id is the folder's name, fixed once it is made; the title is in the file | Changes, windows and URLs name the id, so a new title breaks none of them. |
| A record that cannot be read is a problem the page shows, not a missing project | Its files are still there, and the file is where it is put right. |
| Archived rather than deleted | Its files stay to be read. Deleting is the user's, in the file system. |
| A change names its project; the project does not list its changes | One side holds the link, so the two cannot disagree. |

The store is `apps/server/src/projects/server/store.ts`; the record's shape is
`packages/contracts/src/projects.ts`. How its files are kept is
[project-history-by-corvi](project-history-by-corvi.decision.md).
