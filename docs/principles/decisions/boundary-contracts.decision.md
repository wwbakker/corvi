---
summary: "Boundaries use canonical, executable schemas whose types are derived, and recoverable errors stay domain-specific until the transport translates them."
from:
  - id: local-reasoning
    because: "A schema at the boundary states exactly what crosses it, and a domain error says what went wrong in the caller's terms."
  - id: simplicity
    because: "One schema per shape, with the type derived from it, cannot drift from a hand-written copy."
context: >
  Corvi's server is reached by its own page, the CLI and MCP tools, harness reporters and remote
  Corvi servers; input from all of them is untrusted.
reviewed: 2026-12-18
---

| Decision | Reason and boundary |
| --- | --- |
| Use canonical executable boundary contracts | Reuse shared schemas and derive their types. Validate untrusted input. Domain, wire, persistence, and provider representations may differ intentionally. |
| Keep recoverable errors domain-specific | A small global HTTP-shaped error set erases useful information. Translate errors where the transport or UI needs them. |

## Rules

- [API design](../../guides/api-design.md)
