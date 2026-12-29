---
summary: "What touches the world is a service that a function names in its signature; what decides is a plain function."
from:
  - id: local-reasoning
    because: "Hidden I/O makes a call impossible to judge from its signature; `needs` names all of it, and `fails` how it goes wrong."
  - id: simplicity
    because: "Separating what decides from what does keeps the core small, and a test provides another world."
context: >
  Blood has services and layers in the language. Corvi runs terminals, git and agents for a long time in one process, with a
  thread per connection.
reviewed: 2026-12-28
---

State has one owner, which makes it at the start and releases it at the end. A thread per connection may simply wait, so
there are no callbacks and no queue of events to think about.

## Trade-off

A function that does much has a long list of needs, and so does everything above it.

## Rules

- [Writing Blood](../../guides/writing-blood.md)
