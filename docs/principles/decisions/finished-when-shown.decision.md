---
summary: "The window and the phone ask for the work that is open. What is finished is read where it is shown."
from:
  - id: joy-and-craft
    because: "What is read at each news grows with every change that is completed, so that a window would get slower the longer it is used."
  - id: local-reasoning
    because: "An answer that leaves something out says how much, so that a client never takes it for the whole."
context: >
  On one computer on 2027-01-01 all feedback was 709 KB, for 423 entries of which 12 were open, and all changes 176 KB, for 357 of
  which 4 were open. The window read both after every news of them.
reviewed: 2027-01-01
---

`finished=0` leaves them out of `GET /api/changes` and `GET /api/feedback`. Without it the answer is everything, as it always was, so that
an older client misses nothing. An older server answers everything too, and the client takes that as it comes. Feedback says in `leftOut` how
many it left out. Changes are a bare list, which has no place for that; no page counts them without reading them all.

What was read stays while the window runs. A change or an entry that left the open ones is asked for by its id, so that one that is
completed while you look at it stays on the page.

The price is that a page with finished work reads for a moment when it opens, and says so until it has it. A search of the
open feedback does not search the rest: it says how many it left out, and has a button for them.

The archive is searched and divided into pages by the window, over what was read: Events, a project's changes and the menus need the same
answer, so a server that gave one page of it would be asked twice and save nothing. What the list does not have, such as the text
of a plan, is not searched.
