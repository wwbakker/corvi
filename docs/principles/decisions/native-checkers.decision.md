---
summary: "Types, lint and Effect diagnostics run on native tools (TypeScript 7, oxlint, `@effect/tsgo`); a rule oxlint lacks is a small plugin of our own."
from:
  - id: native-agent-based-development
    because: "Agents run the checks after every edit; seconds instead of minutes means they run all of them."
  - id: simplicity
    because: "One tool per job, without keeping the old compiler beside the new one for its API."
context: >
  TypeScript 7 is the compiler in Go, without the old `ts.*` API. Its sync API does not run under Bun
  (1.4.5 and 1.5.0 tried), its async one does. `@effect/tsgo` embeds one compiler version.
reviewed: 2026-12-27
---

| Decision | Reason and boundary |
| --- | --- |
| `typescript` and `@effect/tsgo` move together | Each `@effect/tsgo` release embeds one compiler version, so it is pinned exactly. With two versions, the type check and the Effect diagnostics can disagree about the same code. |
| The scripts that read code use `typescript/async` (`scripts/parse-sources.ts`, `scripts/outline.ts`) | The compiler is a child process, started and ended by the one call that needs it. Files are parsed together first, so the code that walks them stays synchronous. |
| `effect-tsgo patch` is not used | It rewrites `node_modules`; its `diagnostics` command does the same work without. |
| Our own lint rules are in `scripts/oxlint-plugin.ts` | oxlint has no `no-restricted-syntax`. A rule goes there only when oxlint has none that fits. |
