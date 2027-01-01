---
summary: "Corvi commits a project's files by itself, to a git repository per project, and shares that where the user said."
from:
  - id: projects-are-folders
    because: "Git already versions and compares files, and brings them to another computer."
  - id: joy-and-craft
    because: "Remembering to commit and to push is a step a machine can take."
context: >
  Agents write these files while nobody watches, and there is no review before a commit as there is in a
  change. The same project can be worked on from several computers.
reviewed: 2027-01-01
---

| Decision | Reason and boundary |
| --- | --- |
| A repository per project | A project can be moved, copied or shared on its own. |
| A commit at once of a file the user saves; of the rest once the files have been quiet for a minute, or after ten minutes when they never are | A save is a moment the user chose. A commit per write of an agent would bury what happened; waiting for quiet alone could wait for ever. |
| A save is answered once the file is written, and its commit follows by itself; one project's commits wait for no other's | Git can hang, and nobody should wait for what a machine can do afterwards. The Overview says what is not committed, and why. |
| Pushed only where the user set a remote for it, and then every commit | Where the files go is the user's to decide, and they may hold what must not leave the computer. A remote that git merely knows is not used. |
| Taken in by a fast-forward, and never merged | Two sides with commits need somebody who understands both. Until that is done nothing is pushed or taken in, and the page says why. |
| What comes in runs nothing by itself | Whoever can push there is not the user of this computer: a schedule waits for an approval of its contents, here. |
| No commit during a merge or a rebase, nor with a new file over 50 MB | Someone is at work there, or the history would keep the file for good. The page says why. |
| What the user's own git ignore file names stays out, and the Overview names it | The folder is the user's, and that file keeps an editor's files out of it. But nothing in the project shows that it also keeps out a `PLAN.md`. Only the [copies of records](records-have-a-history.decision.md), where nobody but Corvi writes, ignore that file. |
| A closed project rests: one last commit as it closes, then none until it is opened | Nothing of it runs, so nothing is committed or shared behind your back. |

The loop is `apps/server/projects/src/history.blood`, and the remote is in `apps/server/projects/src/sharing.blood`.
