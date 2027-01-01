---
summary: "An answer counts in the window only while its question stands: once that is old, asked again or replaced by another, its answer is left out."
from:
  - id: local-reasoning
    because: "What takes in an answer need not know what else was asked for, or in which order the answers come."
  - id: simplicity
    because: "It is one rule where the questions are kept, instead of a guard at each page, which some had and others forgot."
context: >
  Each request of the window has a connection of its own, so answers come in any order, and news has a question asked again while the
  first is still out. An answer was known only by what was asked, so an older one could take the place of a newer: an entry of feedback that
  was finished came back as open.
reviewed: 2027-01-01
---

`Model.want` gives each question a number, which its answer brings back. The question stands as long as it is in `Shelf.asked`. Whatever
makes it old takes it out of there, and `Model.answered` looks there for the number.

## Trade-off

When news comes faster than the answers, as it can over a slow connection to another computer, what is on screen stays as it was until there is a
pause. So can the page with leftovers: it goes by news of changes, and its server works out the size of each folder at every read. Showing the
older answer meanwhile is what this is to prevent.

## Rules

- Call `want` from a `follow` that is called at each turn of the loop: what is left out is then asked again when it is still needed.
- What is kept of an answer outside the page goes by what `Model.answered` says too.
- An action has no number, and its answer always counts. Neither has what is read once, for a click: whoever asks that looks whether it still fits.
- `corvi_core.Server` reads the lists it has in its own way: never the same one twice at a time.
