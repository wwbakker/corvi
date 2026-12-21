---
summary: "CI walks the screenshot catalog against the real server and the comparison's own fixture, and fails on a surface that does not arrive, never on how it looks."
from:
  - id: simplicity
    because: "One fixture serves the comparison and the check, so there is no second set of answers to keep in step."
  - id: native-agent-based-development
    because: "The change that moves a surface hears about it from its own checks, not from the next agent that takes a picture."
context: >
  The catalog drifted twice in a week: an entry waited for a row that was gone, and another opened
  files the fixture never held. Nothing failed either time. The walk of one revision takes about a
  minute.
reviewed: 2026-12-19
---

`bun run screens --check` (`scripts/screens/screens.ts`), run by
`tests/integration/e2e/screenCatalog.page.test.ts`. The page tests' fake API would be quicker to start,
but it would need its own answers for every surface, and would not read the fixture.

## Trade-off

The browser tests take about a minute longer. How a surface looks stays a person's to judge: a
baseline in CI would fail on every intended change.
