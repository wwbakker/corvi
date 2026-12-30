---
summary: "macOS tests only what is specific to it: after every merge, and before one only for a change to that."
from:
  - id: innovation
    because: "Changes stay easy to make when none waits for a computer that is not there; a break on `main` is soon seen and fixed."
  - id: simplicity
    because: "A workflow of its own needs only a filter on paths, and leaves the answer of CI to what always gets a runner."
context: >
  GitHub often has no macOS runner for 15 minutes, and then cancels the job, which made the whole of CI red.
reviewed: 2026-12-30
---

What is specific to macOS is what only macOS builds or runs: AppKit, Metal and the menu bar, the terminal host's poller, the system's
libcurl, whisper.cpp, looking up processes, and a file system that takes `A` and `a` for one name. The rules of Corvi are the same
on both systems, and testing them twice took a runner a quarter of an hour. So a difference in a place where nobody expects one is
found by who uses Corvi on macOS, and gets a test there.
