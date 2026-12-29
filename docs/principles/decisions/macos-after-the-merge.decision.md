---
summary: "The tests run on macOS after a merge, and before it only for a change to what is specific to macOS."
from:
  - id: innovation
    because: "Changes stay easy to make when none waits for a computer that is not there; a break on `main` is soon seen and fixed."
  - id: simplicity
    because: "A workflow of its own needs only a filter on paths, and leaves the answer of CI to what always gets a runner."
context: >
  GitHub often has no macOS runner for 15 minutes, and then cancels the job, which made the whole of CI red.
reviewed: 2026-12-29
---

What fails on macOS alone is often not to be foreseen from the files that changed, such as a file name that is no UTF-8. So
everything still runs there, on `main`, and the filter is short: the code that only macOS builds or runs, and the
versions of what is built with it.
