---
summary: "A workspace's harness profile named like a built-in hides it, as for every other kind of file, and runs where no profile is chosen; a repository's cannot take the name."
from:
  - id: simplicity
    because: "One rule for every kind of copy: the same name hides the built-in. A reserved name needed its own naming, its own copied text and its own explanation."
  - id: typed-configuration-files
    because: "A file's name is its identity, and a more specific place hides the less specific one; harness profiles were the exception."
context: >
  Every profile's chain ends at a built-in, and a harness's own profile is what a pane or a subagent
  runs when none is chosen. A stored choice may name either file by its key.
reviewed: 2026-12-20
---

A chain still ends at a built-in: a copy that names no base is based on the built-in it hides, and a built-in's own base is looked up among the built-ins only, so no copy can make a loop of a shipped chain.

| Decision | Reason and boundary |
| --- | --- |
| With no profile chosen, the workspace's copy runs while it is on, resolves and runs that harness; else the built-in | A copy is made to be used. A broken one must not stop every pane of the workspace. |
| A stored `builtin:` key stays the shipped profile | A key names one file, here as everywhere. Selectors show a hidden built-in only where it is the choice. |
| A repository's file of a built-in's name is refused | Otherwise checking out a repository would change the program environment of a change's panes without anyone choosing it. |

## Rules

- [Configuration: harnesses and harness profiles](../../manual/configuration.md#harnesses-and-harness-profiles)
