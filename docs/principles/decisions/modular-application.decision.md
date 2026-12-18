---
summary: "Corvi is a modular application with good internal APIs and explicit dependencies, not an extension platform."
from:
  - id: simplicity
    because: "A plugin host, public SDK and dynamic discovery are a second product to design and keep compatible; included features need only good APIs."
  - id: innovation
    because: "Without a public extension contract, any internal API can change in one sweeping change."
context: >
  Every feature Corvi has is built in this repository by its own developers. There are no third-
  party extension authors to serve, and out-of-tree loading had been removed.
reviewed: 2026-12-18
---

Included functionality needs good APIs and explicit dependencies, not a third-party plugin host. Out-of-tree loading and its public contract are removed. External extensibility is a separate future decision.

## What is not being built

- A public extension SDK, marketplace, dynamic discovery, or hot-reloadable plugin system.
- A distributed workflow engine, event-sourced application, or exactly-once execution system.
- A custom dependency-injection framework above Effect Layers.
- A generic provider interface that pretends every vendor supports identical operations.
- An OpenCode fork, or copying its architecture to resemble its implementation.

OpenCode informs the separation of schemas, services, transports, integrations, and lifetimes, and the use of executable boundary tests. Its package count, migration compatibility layers, and custom runtime infrastructure are not templates for Corvi.

## Decisions still required before related features

1. **Terminal resume:** reattach a live session, recreate one after termination/reboot, or resume its agent conversation? These remain separate capabilities even if one button composes them.
2. **Status-triggered scripts or prompts:** failure reporting, retry/duplicate policy, ordering, and whether any run is a precondition for a transition. Do not hide these choices in event handlers.

These gates do not block package extraction. They do block inventing behavior for future features.

## Rules

- [Architecture](../../guides/architecture.md)
