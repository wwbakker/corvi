---
summary: "CI runs the tests in parts beside each other, each with a cache of its own that main renews once a day; the last part is all that the others are not."
from:
  - id: innovation
    because: "A change does not wait in a row for what can be tested beside each other."
  - id: simplicity
    because: "The parts are paths. There is no list of files to keep and no timing to balance by, and a new test file is always in one."
context: >
  Compiling Blood fills the 4 cores of a runner by itself, and runners cost nothing for a public repository. GitHub never replaces
  a cache under its key, and keeps 10 GB of them for a repository.
reviewed: 2026-12-30
---

The window's tests and the server's own Blood code have a runner each, since they mostly compile. A cache for every commit would push
out the others, and one that is only renewed with the dependencies has less of the code each day. What a pull request saves nobody
else can read, so only `main` saves.
