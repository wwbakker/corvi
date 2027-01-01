---
summary: "Types and lint run on native tools (TypeScript 7, oxlint, Blood's own), all lint with one command; a rule is an error or it is off."
from:
  - id: native-agent-based-development
    because: "Agents run the checks after every edit; seconds instead of minutes means they run all of them. A finding that fails nothing hides the one that does."
  - id: simplicity
    because: "One tool per job, and one place where it runs: no test lints."
context: >
  TypeScript 7 is the compiler in Go. The Blood code is checked by its own compiler, whose lint lets advice pass and
  has no setting for that.
reviewed: 2027-01-01
---

Our own rules are in `scripts/oxlint-plugin.ts`, since oxlint has no `no-restricted-syntax`. A rule goes there only when oxlint
has none that fits.

`bun run lint` fails on Blood's advice too (`lintBlood` in `packages/blood`). What is not worth fixing everywhere is off in
`blood-lint.json`; a newer Blood with a new rule asks for that choice when Corvi moves to it.
