---
summary: "One page has the projects, the workspaces and their files, with the terminals of all projects over it."
from:
  - id: simplicity
    because: "Two pages showed the same files, and a project's own page had a third tree of them."
  - id: joy-and-craft
    because: "The terminals of a project stay in view while you edit its files or those of its workspace."
  - id: project-configuration
    because: "A project's folder is a place for configuration, so it belongs beside the other places."
context: >
  Projects had a list and a page each, and Configuration had a tree of the workspaces. An agent of a project and the
  workflow it had to change were two pages apart.
reviewed: 2026-12-29
---

| Decision | Reason and boundary |
| --- | --- |
| The tree has every project and workspace, whatever is picked over the list of changes | It is where you go to find something, and a filter you set elsewhere would hide it. |
| The strip has the terminals of all projects, each with its project's name | An agent of another project that waits is one click away. A change's terminals stay with the change. |
| **Actions** is for the project whose terminal is in front, and names it | A prompt goes into that terminal, so the file that is open beside it does not count. |
| What is picked over the list of changes is everything, a workspace or a project | A project is picked for the same reason as a workspace: to see only what belongs to it. |
| Ideas are in the list of changes | An idea is a change in its first state, and shows that itself. |

## Rules

- [The interface: Projects & Workspaces](../../manual/interface.md#projects--workspaces)
