---
summary: "Corvi commits a project's files by itself, to a git repository per project, and never pushes."
from:
  - id: projects-are-folders
    because: "Git already versions and compares files."
  - id: joy-and-craft
    because: "Remembering to commit is a step a machine can take."
context: >
  Agents write these files while nobody watches, and there is no review before a commit as there is in a
  change.
reviewed: 2026-12-27
---

| Decision | Reason and boundary |
| --- | --- |
| A repository per project | A project can be moved, copied or given a remote on its own. |
| A commit once the files have been quiet for a minute, or after ten minutes when they never are | A commit per save would bury what happened; waiting for quiet alone could wait for ever. |
| Never a push | Where the files go is the user's to decide, and they may hold what must not leave the computer. |
| No commit during a merge or a rebase, nor with a new file over 50 MB | Someone is at work there, or the history would keep the file for good. The page says why. |

The loop is `apps/server/src/projects/server/history.ts`.
