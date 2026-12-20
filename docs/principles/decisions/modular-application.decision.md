---
summary: Modularize the code, be explicit with internal dependencies.
from:
  - id: simplicity
    because: "Makes it easier to understand the architecture/conceptualize"
  - id: innovation
    because: "Makes it easier to make changes within a module, since dependencies are explicit and you can focus on a smaller part."
context: >
  Every feature Corvi has is built in this repository by its own developers. There are no third-
  party extension authors to serve, and out-of-tree loading had been removed.
reviewed: 2026-12-18
---

Included functionality needs good APIs and explicit dependencies, not a third-party plugin host. Out-of-tree loading and its public contract are removed. External extensibility is a separate future decision.