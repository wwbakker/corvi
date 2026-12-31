---
summary: "macOS tests only what is specific to it: once a night when `main` changed, tried each hour until a runner came, and before a merge only for a change to that."
from:
  - id: innovation
    because: "Changes stay easy to make when none waits for a computer that is not there; a break on `main` is seen within a day and fixed."
  - id: simplicity
    because: "A workflow of its own leaves the answer of CI to what always gets a runner, and a schedule that tries again needs no queue of ours."
context: >
  GitHub often has no macOS runner for 15 minutes, and then cancels the job and calls its workflow failed. There is no setting to
  wait longer. After every merge that was a third of the runs, which looked like broken merges.
reviewed: 2026-12-31
---

What is specific to macOS is what only macOS builds or runs: AppKit, Metal and the menu bar, the terminal host's poller, the system's
libcurl, whisper.cpp, looking up processes, and a file system that takes `A` and `a` for one name. The rules of Corvi are the same
on both systems, and testing them twice took a runner a quarter of an hour. So a difference in a place where nobody expects one is
found by who uses Corvi on macOS, and gets a test there.

A commit is tested when its tests came to an answer, also a bad one. A job without a runner tested nothing: it is tried again, and is
not called a failure where Corvi shows the CI. The last run of a night often had nothing to test and is green, so there is no badge of
it.
