---
summary: "The server adds up what the work of a project took to one small table for a period, and the window groups, filters and divides it."
from:
  - id: simplicity
    because: "One answer serves every combination of a measure, a division and a filter. An address or a script for each would grow with every question."
  - id: joy-and-craft
    because: "A click asks the server for nothing, so looking around in the numbers has no waits."
context: >
  A year of a busy project is about 7,000 rows, or 1 MB, which the window goes through in some milliseconds. Its records are
  tens of megabytes.
reviewed: 2027-01-01
---

| Decision | Reason and boundary |
| --- | --- |
| The measures and what they are grouped by are fixed lists | This is no language for questions: others are [scripts](queries-are-scripts.decision.md). |
| Per change is the median of the changes that were completed in the period, with all that they took | Half a change looks cheap, and a few are enormous. |
| Trials are never among the changes that a number per change is from, unless a benchmark is looked at | They do work again that was done before ([trials](trials-are-changes.decision.md)). |
| What a record does not say of a model, a harness or a workflow comes from its change, and the page says so | One agent does nearly all of a change with one model. |
| What is not known of a change is left out and counted, and never 0 | Otherwise a change without a pull request would be one of 0 lines. |
| The table is of one project | Comparing projects needs the records of all of them, and nobody has needed it yet. |
