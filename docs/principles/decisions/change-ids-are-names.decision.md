---
summary: "A change's id is a readable name, with a number when it is taken, and no other change ever gets it."
from:
  - id: plain-files-on-disk
    because: "The id is the folder of the change, which people and agents open, read and name to each other."
  - id: simplicity
    because: "One name for the folder, the branch and the address needs no table between them, and a finished change can always come back under its own."
context: >
  A pull request is found by the name of its branch, whatever its state. A branch name that is used
  again finds the merged pull request of the earlier change, and the new work would count as merged.
reviewed: 2026-12-31
---

Changes can have the same title. A name that Corvi makes, of a title or an issue, gets the first number that is free, for the id and the branch alike: a branch that a repository has, of whomever, counts as taken too. A name that the user typed is taken as it is or refused: they chose it, and a command that an agent repeats does not make a second change.

## Trade-off

The number says only which came first. Two changes of one title are told apart by it, and not by what they are about.

The name is chosen once. A repository that a change gets later can have a branch of that name, and the change then goes on with it.
