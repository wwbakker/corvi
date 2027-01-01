---
summary: "A subject has one package that owns its rules, its files and its state; the compiler holds each to the packages that its manifest names."
from:
  - id: modular-application
    because: "A modular application needs boundaries that are visible and checked, not only conventions."
  - id: local-reasoning
    because: "A manifest and what is public say what a package may use and what it offers, without reading its source."
context: >
  The server has about thirty packages. Blood refuses what a manifest does not name, what is not public, and cycles. Packages
  can only share code within one workspace.
reviewed: 2026-12-29
---

| Decision | Reason and boundary |
| --- | --- |
| Packages are by subject, not by kind of code | Changes, repositories, terminals and agents are distinct things. A screen or a first caller does not define one. |
| Only the program knows all of them | It provides what one needs of another, and does what several do together. |
| The server, the window and the phone app share one workspace | They use the same types of the API, and the window and the server the same YAML and rules of a workflow. |
| What the server and the window share is in a package that belongs to neither | A change of what only the window knows then touches nothing that the server is built from. One is left the other way: the window's `app` uses the server's `base`, to find the folders and the processes of a server. |
| Harnesses and trackers are cases, not plug-ins | There are four and three, all of them ours. A new one is a case that the compiler asks for wherever it matters. |

## Rules

- [Architecture](../../guides/architecture.md)
