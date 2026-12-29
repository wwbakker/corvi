---
summary: "The window selects in a one-line field with the mouse itself, by dragging and with more clicks, over the library's field."
from:
  - id: joy-and-craft
    because: "Selecting with the mouse is expected in every field, and one that cannot do it is in the way all day."
  - id: simplicity
    because: "The library finds the letter under the pointer, the word around it and the count of the clicks, so its rules are the only ones, and its field stays as it is."
context: >
  The field of Blood 0.0.26 puts its cursor where it is pressed, and does nothing with a second click or while the pointer
  then moves.
reviewed: 2026-12-29
---

It is `Model.sweep_field` in `apps/window/app/src/window/pointer.blood`, for every field at once. It calls functions of Blood
that are not offered to others, so a newer Blood can take them away: the compiler says so then. When Blood's own field selects
with the mouse, this goes.
