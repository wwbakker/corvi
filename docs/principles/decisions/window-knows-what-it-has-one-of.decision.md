---
summary: "What the window keeps only one of, whatever it is about, is listed in one place, and asking and answering go by that list."
from:
  - id: local-reasoning
    because: "A page says what it needs, and need not know what another page, or the same one before, asked for in its place."
  - id: simplicity
    because: "It is one rule instead of one at each page, where it was forgotten several times and nobody saw it."
context: >
  The window asks for something once, until there is news of it, and most pages keep only what they show. What was left and is
  opened again was then not asked for again, and an answer that came late took the place of a newer one.
reviewed: 2026-12-30
---

`Then.single` in the window names what an answer takes the place of. Asking for something else in that place forgets what
was there, so that it is read again when you come back, and an answer that something else was asked for since is left out.

## Trade-off

Going back and forth reads again what was read a moment ago. Two parts of one screen can not want different things in one
place; a test draws every screen and sees that it stops asking.

## Rules

- What a page keeps one of is in `Single`, and its `Then` says what it is about.
- Azure DevOps is the exception: it counts the reads that are out, and one that is left out would stay counted. It makes its
  topics old itself when the workspace changes.
- An answer to something else that fills such a place too, as that to a saved template does, asks `is_late` first.
- Who empties such a thing and does not ask for another at once calls `clear`.
