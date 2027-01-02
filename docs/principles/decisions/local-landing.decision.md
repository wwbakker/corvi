---
summary: "A repository of a change lands by a pull request or by a local merge, and its record says which; without a remote it is always local."
from:
  - id: simplicity
    because: "Both end as one commit on a branch, and everything after the merge is the same: the checkout and the branch go, and the change is archived."
  - id: local-reasoning
    because: "The record says how work lands, instead of Corvi guessing it from whether a pull request happens to be there."
  - id: joy-and-craft
    because: "Work on a repository of your own should be finished without a pull request, and without saying yes to warnings about one."
context: >
  On 2027-01-02 completing asked GitHub about every repository, and refused a change with one that has no remote.
reviewed: 2027-01-02
---

| Decision | Reason and boundary |
| --- | --- |
| `merge: "local"` on a repository in the change's record; nothing is a pull request | Who has a remote mostly wants a review. It can change while the work goes on, and the checkout stays as it is. |
| One squash commit | It is what completing does on GitHub, so a branch reads the same whichever way work came into it. |
| The commit is made first, without a checkout, and the branch then only moves forward to it | Where the branch is checked out, git itself refuses to write over uncommitted work, and nothing has changed when it does. |
| A conflict is a reason not to complete; Corvi resolves none | It is resolved in the change, where its tests run. |
| A new branch starts from the branch of the repository itself that it goes into | The remote does not have what was merged here before. |
| Nothing is pushed or pulled | Which of the user's branches go to a remote is theirs to say. |

What decides is in `apps/server/changes/src/landing.blood`, and what merges in `apps/server/git/src/landing.blood`.

## Rules

- [Repositories and checkouts](../../manual/changes.md#repositories-and-checkouts)
- [Completing a change](../../manual/changes.md#completing-a-change)
