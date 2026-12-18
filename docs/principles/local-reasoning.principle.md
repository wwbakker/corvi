---
summary: You can read a function's or module's signature and know what it does, without reading its implementation.
priority: 2
context: >
  Humans and agents both work with a limited window of context. Corvi is a multi-package
  TypeScript application with long-lived processes (terminals, agents, git worktrees), where hidden
  state and hidden I/O are the usual source of surprises.
reviewed: 2026-12-18
---

Explicitness, a functional style, and minimal, explicit state. What a call does — its inputs, its effects, its failures — is in its signature.

## Why

It reduces the context a reader needs, human or agent; it keeps modules independent; and it makes parallel work and testing easier, since a piece can be exercised without the rest.
