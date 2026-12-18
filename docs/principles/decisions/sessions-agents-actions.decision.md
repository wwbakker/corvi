---
summary: "Terminal sessions, agent conversations and script or prompt runs are separate operations, even when one button composes them."
from:
  - id: local-reasoning
    because: "Attaching a running terminal, recreating a process and resuming a conversation do different things; one name for all three hides which happens."
context: >
  A Corvi window can hold a shell, a harness's agent conversation, or a script run, and each can
  end, be reattached, or be resumed on its own.
---

Attaching a running terminal, recreating a process, and resuming a conversation are different operations. Scripts and prompts run from buttons, the command palette and agents; none runs on its own when a status changes.

## Rules

- [Architecture: sessions and lifetimes](../../guides/architecture.md#sessions-and-lifetimes)
