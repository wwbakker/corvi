---
summary: "The window extends the selection of a one-line field while the pointer drags, over the library's field."
from:
  - id: joy-and-craft
    because: "Selecting with the mouse is expected in every field, and one that cannot do it is in the way all day."
  - id: simplicity
    because: "The library finds the letter under the pointer, so there is one rule for that, and its field stays as it is."
context: >
  The field of Blood 0.0.26 puts its cursor where it is pressed, and does nothing while the pointer then moves.
reviewed: 2026-12-29
---

It is `Model.sweep_field` in `apps/window/app/src/window/pointer.blood`, for every field at once. It calls a function of Blood
that is not offered to others, so a newer Blood can take it away: the compiler says so then. When Blood's own field selects by
dragging, this goes.
