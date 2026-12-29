---
summary: "The window draws the terminal's find bar itself, over the library's."
from:
  - id: joy-and-craft
    because: "The bar must blink, point and look as every other field does."
  - id: simplicity
    because: "It is made of the window's own field and buttons, and the library stays as it is."
context: >
  Blood 0.0.26 draws a bar of its own that cannot be styled, and drops the highlights when that bar is closed.
reviewed: 2026-12-29
---

The bar is in `apps/window/app/src/terminal/finding.blood`. The library still does the finding, and its bar is open
underneath. When it can find without drawing one, the cover can go; when a newer Blood moves its bar, a picture of the
window shows it beside ours.
