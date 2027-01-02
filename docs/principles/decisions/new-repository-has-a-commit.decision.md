---
summary: "A repository that Corvi makes for the user has an empty first commit, in the user's name."
from:
  - id: simplicity
    because: "Worktrees, clones and merging then work as for any repository, without a case for one that has no commits."
  - id: joy-and-craft
    because: "A change can start from it at once."
context: >
  Of a repository without commits git checks nothing out in a clone, and a worktree of it has no branch to start from or to merge into
  (tried with git 2.56).
reviewed: 2027-01-02
---

It has no files: a README, a licence or a `.gitignore` is the user's to choose. It has no remote either. When git refuses the commit, as it does where
it does not know who the user is, what was made is taken away again, and git's words say why.
