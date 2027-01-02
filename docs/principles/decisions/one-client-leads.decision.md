---
summary: "Every client that shows a terminal is live and can type; one of them leads, and its room is the terminal's size."
from:
  - id: server-owned-screen
    because: "A client only draws the screen that the server has, so there can be more than one of them."
  - id: joy-and-craft
    because: "Looking at a terminal disturbs nobody who works in it, and nobody loses sight of it."
  - id: simplicity
    because: "A program has one size. One client that decides it is easier to follow than a size made out of all of them."
context: >
  A program draws for one terminal and hears one answer to what it asks.
  Blood's pane draws any number of columns and rows, with cells of any size.
reviewed: 2027-01-02
---

How it works is in the [terminal architecture](../../guides/terminal-architecture.md#the-screen-of-a-terminal).

| Decision | Reason and boundary |
| --- | --- |
| Opening a terminal leaves the lead where it is; only **Take over** moves it | A look from the phone would otherwise draw the screen at the computer all over again. The price is one tap on the phone when you want to work there, since a window stays connected to what it showed, also out of sight. The user chose this over the last one that opens it. |
| The lead goes to another client when the one that has it is gone | The window has its size again as soon as the phone is put away. |
| The others draw that size, smaller when it does not fit | You see what is there as it is, with the pointer where it belongs. Below 6 points Blood draws no smaller text: then the part with the cursor is shown, as whoever types wants to see where. It can be moved by hand, and stays there until you type. |
| They are sent the whole screen when the size changes | Otherwise every client would have to wrap its rows at the same byte as the server. |
| Only the client that leads is waited for | A phone on a bad connection may not hold up a program that is used at the computer. |

## Left out

The size that fits all of them, as tmux can have it: one small window makes everything small. And the lead to whoever typed
last: the program would draw all of itself again at each change of hands.
