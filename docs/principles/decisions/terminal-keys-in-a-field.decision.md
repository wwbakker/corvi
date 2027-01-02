---
summary: "On Linux the keys that copy and paste in a terminal do so in every text you edit too."
from:
  - id: joy-and-craft
    because: "Half of the window is terminals: one pair of keys has to copy and paste wherever you are in it."
  - id: simplicity
    because: "The key is handed on to Blood's field as the one it knows, so there is one way to copy and paste in a field."
context: >
  The field of Blood 0.0.30 knows only Ctrl+C, X and V. Omarchy's Super+C and Super+V send Ctrl+Shift+C and V to a window that it was told is a
  terminal, as people do for Corvi.
reviewed: 2027-01-02
---

It is `apps/window/app/src/window/clipboard.blood`, for every field of one line at once, and for a page that does something with Ctrl+V,
as a backlog entry does with a picture; a text of more lines knows the keys itself (`Pad.press`). They are keys of the window, so a terminal that has the keyboard has them first.
