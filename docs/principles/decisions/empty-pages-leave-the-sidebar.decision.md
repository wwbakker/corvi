---
summary: "A page that says it has nothing to show is left out of the sidebar, without a setting, and its URL still opens it."
from:
  - id: joy-and-craft
    because: "An entry that leads to an empty page is a needless click, and a line to read past all day."
  - id: simplicity
    because: "Whether there is something to show decides, so there is no setting to find or explain."
context: >
  Leftovers is the only page that says so: it is empty most of the time, and nothing is started from
  it. A page the user starts something from stays listed when empty.
reviewed: 2026-12-20
---

The integration says it (`isEmpty` on its `Page`), the server passes it on as `empty` in the page list,
and the browser knows no page by name for it. The open page keeps its entry until the user leaves it.
