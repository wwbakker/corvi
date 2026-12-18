---
summary: "Side effects live in Effect services built by Layers, with scopes owning cleanup; pure logic stays plain functions."
from:
  - id: local-reasoning
    because: "When imports or helpers hide I/O you cannot tell what a call does from its signature; an Effect's type names its dependencies and failures."
  - id: simplicity
    because: "Separating pure transformations from I/O keeps the core logic small and easy to compose."
context: >
  Corvi is a multi-package TypeScript/Node application with terminals, git worktrees and agents,
  where test isolation and predictable resource cleanup matter. It runs on Effect 4.
reviewed: 2026-12-18
---

Layers construct services, Effects describe work, and scopes own cleanup. Pure transformations remain ordinary functions. No import-time application initialization or hidden live-service fallback.

## Trade-off

More ceremony up front (Layers, typed errors) in exchange for never guessing where I/O happens or who cleans up.

## Rules

- [Effect conventions](../../guides/effect-conventions.md)
