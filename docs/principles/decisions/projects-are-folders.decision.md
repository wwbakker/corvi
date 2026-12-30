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
reviewed: 2026-12-30
---

| Decision | Reason and boundary |
| --- | --- |
| The folder is the project; `PROJECT.md` in it is the record | There is no index to fall out of step. A folder made by hand with a `PROJECT.md` is a project too. |
| The id is the folder's name, fixed once it is made; the title is in the file | Changes, windows and URLs name the id, so a new title breaks none of them. |
| A record that cannot be read is a problem the page shows, not a missing project | Its files are still there, and the file is where it is put right. |
| Closed rather than deleted | [Closing](closed-with-the-workspace.decision.md) puts it out of sight. Deleting is the user's, in the file system. |
| A change names its project; the project does not list its changes | One side holds the link, so the two cannot disagree. |
| A repository is written down by the address of its `origin`, without a login | A folder means nothing on another computer. The clone is looked for when it is needed. |
| Addresses are compared by host and path, not as text | SSH and HTTPS lead to the same repository. |

The records are `apps/server/projects`; where a repository is on this computer is `apps/server/changes/src/clones.blood`. How a
project's files are kept is
[project-history-by-corvi](project-history-by-corvi.decision.md).
