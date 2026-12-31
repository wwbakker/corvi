---
summary: "Corvi opens with its raven flying to its icon in half a second, over the wait for the server, while the window fades in; a click, Escape or a key that does something ends it, and you set how long it takes, or that there is none."
from:
  - id: joy-and-craft
    because: "What you open every day may be a pleasure to open, and it takes no time from you: the lists are not there sooner without it, and a key that does something still does it."
  - id: simplicity
    because: "What is on screen is a function of the time since the first frame, over the window as it is: no splash window, and nothing that is laid out twice."
context: >
  The window opens at once, and the server's lists come about 0.7 seconds later: just after a flight of half a second. Blood 0.0.28
  cannot say whether the system asks for less motion: when it can, that should leave the flight out.
reviewed: 2026-12-31
---

The column and the page come in from the first frame until the raven has landed, by their opacity alone
(`apps/window/app/src/window/flight.blood`). A size or a scale that changes would lay the page out again, and would move the icon
that the raven lands on. A click on them during the flight presses nothing, since they are not all there yet. A notice is over the
flight, and can be read and pressed.

The slider for its length has a stop for each tenth of a second up to one, and then for each second up to 10: a tenth is a lot in a
short flight and nothing in a long one.
