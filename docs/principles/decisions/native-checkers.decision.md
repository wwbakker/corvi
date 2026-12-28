---
summary: "Types and lint of the TypeScript run on native tools (TypeScript 7, oxlint); a rule oxlint lacks is a small plugin of our own."
from:
  - id: native-agent-based-development
    because: "Agents run the checks after every edit; seconds instead of minutes means they run all of them."
  - id: simplicity
    because: "One tool per job."
context: >
  TypeScript 7 is the compiler in Go. The Blood code is checked by its own compiler, whose lints are errors here.
reviewed: 2026-12-28
---

Our own rules are in `scripts/oxlint-plugin.ts`, since oxlint has no `no-restricted-syntax`. A rule goes there only when oxlint
has none that fits.
