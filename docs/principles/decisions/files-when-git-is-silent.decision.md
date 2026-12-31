---
summary: "When git does not say which files there are, Corvi goes on by what is on disk and says why; it never passes that off as git's answer."
from:
  - id: local-reasoning
    because: "An answer that was made in another way says so itself, so nobody takes it for git's or has to guess what is different."
  - id: joy-and-craft
    because: "A broken repository does not close its files: Corvi is where you look at them and mend it."
context: >
  Git says which files of a project and of a checkout there are, and which of them it can bring back. It can be stopped by
  the time limit, be killed, or find its repository damaged. Mostly that passes by itself.
reviewed: 2026-12-31
---

| When git does not answer | What Corvi does |
| --- | --- |
| Which files there are | It lists what it can read on disk, ignored files too, and the same answer says why. As in a folder without git, a link that leads outside is left out, and a folder that cannot be read is named. |
| What a deletion would lose | It warns that all of it may be lost, says why, and leaves it to the user. Once git answers, the user is asked again. |
| Which files of a folder are copied to another place | It stops: files that git ignores, such as a password, would go along. |
| How a project stands in its history | It says that this is not known, and why: not that nothing is committed, nor that the project is only on this computer. |
| Whether git ignores a file that was just made | It says nothing of it: the file is there, and that is no failure. |

For what somebody waits for, a list, a project's history or the look at what a deletion loses, git has 10 seconds. What does not need git does not
ask it first: a file is read and saved without it, and [its commit follows](project-history-by-corvi.decision.md).

The programs that Corvi runs share a number of places, and those of one folder get at most half of them. So where git hangs, what
is asked of it again and again waits there, and the other folders go on. For a list that wait is part of its 10 seconds.

## Trade-off

A file that git could have brought back is called one that may be lost, and one that is gone for good is called no more than that.
