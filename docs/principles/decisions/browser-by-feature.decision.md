---
summary: "The browser code is organized by feature and reaches the server only through typed network operations, never backend internals."
from:
  - id: local-reasoning
    because: "A feature's views, state and UI logic together can be understood in one place."
  - id: workspace-packages
    because: "The browser is a package like the others: it depends on contracts and the client, not on the server's source, even as types."
context: >
  The interface is React in `@corvi/ui-corvi`, served by the local server and also run in Electron;
  remote workspaces are reached through the local server as a gateway.
reviewed: 2026-12-18
---

Keep a feature's views, state, and UI logic together. The browser consumes typed network operations; it does not import backend internals, even as types.

## Rules

- [Style: browser code](../../guides/style.md#browser-code)
