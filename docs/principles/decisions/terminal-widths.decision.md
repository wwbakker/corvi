---
summary: "Every terminal counts the columns of a character by grapheme cluster: an emoji takes two, of however many characters it is."
from:
  - id: server-owned-screen
    because: "The server's screen is sent to a client again, and stays the same only when both count alike."
  - id: joy-and-craft
    because: "The interfaces of agents count like this, so their boxes and full lines close where they should."
context: >
  The server's screen, the window and the phone all use Blood's `vt`.
  Shells such as zsh count single characters, so `❤️` is one column to them.
reviewed: 2026-12-28
---

A line that fills its row in one and not in the other wraps when the screen is sent again, and everything under it moves.
`apps/window/terminal/src/widths_tests.blood` lists texts with their widths, so a new version of Blood that counts otherwise is
noticed.
