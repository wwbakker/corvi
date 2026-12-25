---
summary: "A change's checkout is a worktree unless you choose a clone: a whole repository of its own, made from the source repository and returned to it."
from:
  - id: simplicity
    because: "A linked worktree's `.git` is a file naming a path in the source repository, so it works only where that repository is."
  - id: local-reasoning
    because: "Everything git knows about a change's branch is in the change's own directory."
context: >
  Every worktree of a repository shares one stash stack and one set of branches, which agents working
  side by side can get in each other's way with.
reviewed: 2026-12-25
---

| Decision | Reason and boundary |
| --- | --- |
| A new checkout is a **worktree**; a **clone** is offered beside it (`kind: "clone"` in the change's record), and a record that names no kind is a worktree | A worktree is cheap and its branch is in the source at once. A clone is for work that should share nothing with the source. A checkout keeps the kind it has: nothing is converted. |
| The clone has the source's **remotes** under their own names, with the refs the source had, and the source itself as `source` | `origin` is the real remote, so a push and a pull request go where they always did, and making a clone needs no network. A source with no remote is the clone's `origin`. |
| It **borrows nothing**: hard-linked or copied objects, never alternates; the source's own settings and `info/exclude`; no hooks, but `core.hooksPath` | A clone that pointed back at the source would break when the source is moved or cleaned up. Hooks in `.git/hooks` are the source's own programs, not the project's. |
| Git questions about a change's branch are asked **in the checkout** | A clone's branch and remote refs are its own; the source does not have them until they are returned. A worktree shares the source's, so for one the two are the same. |
| A change names its base and target **as the source has them**; a clone reads a branch of the source's own under its remote for the source | The record stays the same whatever the kind of checkout, and a pull request's base is still the plain name. The clone fetches the source's branches from disk when it refreshes. |
| Before a clone is removed, its **branches go into the source** | A cancelled change's commits survive as they do with a worktree, and reopening finds the branch. A branch the source cannot take (it has its own commits there) is kept beside it under `corvi-kept/`. |

**Boundary.** Submodules and Git LFS objects are not set up by Corvi for a clone, as they are not
for a worktree: a repository's `onCreate` script does that. A stash made in a clone goes with it.
