---
summary: "The window watches its connections itself, with watches that last one turn of its loop, and draws only when something on the page is different."
from:
  - id: joy-and-craft
    because: "Corvi is open all day, and a message of Blood's loop draws the whole window, also when nothing on it changed."
  - id: simplicity
    because: "A watch that lasts one turn cannot stay on a connection that was closed, and nothing has to keep account of which one it was for."
context: >
  Blood 0.0.29 watches a descriptor by its number, and holds the connection that had it. Each request of the window has a connection of its
  own, so within seconds a new one had the number of a closed one: the window drew every frame for as long as it was open, and did not
  hear the new one by itself. Rethink it when `Shell.fd` can wake the loop without a message and sees that it is another connection.
reviewed: 2027-01-01
---

The watches are in `apps/window/app/src/window/watches.blood`, and the loop is in `serve.blood` beside it.

## Rules

- What the loop changes on the page outside a message asks for a redraw itself: nothing else draws it.
- What is printed in a terminal draws the window only when that terminal is in front.
- No `Shell.fd` in the window.
