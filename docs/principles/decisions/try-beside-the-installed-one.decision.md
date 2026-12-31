---
summary: "Any worktree's Corvi can be opened beside the installed one, on a sandbox server, by a script and by a button in the update dialog."
from:
  - id: joy-and-craft
    because: "Looking at a change before it is installed has to be one click, or it is not done."
  - id: native-agent-based-development
    because: "The agent that made a change and the user who judges it look at the same thing, started the same way."
  - id: typescript-around-corvi
    because: "It is a script of the checkout that is tried, so the installed Corvi needs to know only its name."
context: >
  Installing a worktree was the only way to see it with the pointer in hand, and that replaces the Corvi in which one works. The user
  chose a sandbox server for it over made-up work: terminals and git are what is most often looked at.
reviewed: 2026-12-29
---

A sandbox shares no files, no server and no terminal host with the Corvi that is used, and it cannot power the computer off, since
whoever tries things presses every button. Made-up work (`--drawn`) stays for pages that a sandbox leaves empty. The window of it says
which branch it is, in its title and in the column.

A second server (`--far`) stands for another computer, also with an older Corvi. That one is built and started by the scripts of its
own commit, so nothing here knows how an older Corvi works. What they are asked, and the line of JSON that they answer, are therefore
kept as they are: `sandbox:server` with `--root`, `--agents`, `--remote` and `--json`.

`app:try`, and `app:try --build`, are called by an installed Corvi of another version, as `app:install` is: they keep their names.
