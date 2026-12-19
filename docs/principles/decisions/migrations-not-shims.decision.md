---
summary: Migrations, not shims.
from:
  - id: innovation
    because: Corvi can change often, and shouldn't be held back for user comfort/being scared of breaking things.
  - id: simplicity
    because: Main code containing legacy fields makes things more complex and spaghetti.
context: Corvi is changed over time, which also affects user configuration.
reviewed: 2026-12-18
---

## Migrations, not shims

Migrating existing user and configuration files is good when reasonable. But [simplicity](../simplicity.principle.md) wins: the main code does not fill with legacy fields, compatibility shims and exceptions to keep old shapes working.