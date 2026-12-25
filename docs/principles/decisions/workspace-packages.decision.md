---
summary: "Packages are Bun workspaces organized by capability, integrations are ordinary packages, and `bun run boundaries` enforces the declared graph."
from:
  - id: modular-application
    because: "A modular application needs boundaries that are visible and checked, not only conventions."
  - id: local-reasoning
    because: "A package's manifest and explicit exports say what it may use and what it offers, without reading its source."
context: >
  Corvi has around twenty workspace packages (apps, capabilities, integrations, harnesses).
  Workspaces alone do not prevent source-path imports; Bun is the toolchain, Node the server
  runtime.
reviewed: 2026-12-18
---

| Decision | Reason and boundary |
| --- | --- |
| Use Bun workspaces for package boundaries | Manifests and explicit exports make dependencies inspectable. Enforce the graph with tooling; workspaces alone do not prevent source-path imports. Bun remains the toolchain, not the server runtime. |
| Organize backend packages by capability | Changes, repositories, terminals, and agents own distinct concepts. `change-operations` composes them. A screen or first caller does not define a lower-level API. |
| Make integrations ordinary packages | They may build on other approved capabilities or integrations. They are not restricted to a privileged core API. External-system implementations remain outside application policy. |

## Rules

- [Architecture: ownership and the dependency graph](../../guides/architecture.md)
- `architecture.json`, checked by `bun run boundaries`
