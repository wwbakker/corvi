---
summary: "A view opens beside its terminal when the page has room for the least width of both, and has the page to itself otherwise."
from:
  - id: joy-and-craft
    because: "What opens can be used at once, without a click to make it larger, and a wide window is not left half empty."
  - id: simplicity
    because: "One rule and a least width per view replace an exception for Files and one limit that suited no view in particular."
context: >
  A workflow or files need about twice the width of a plan, but every view except Files opened half and half in all but the
  narrowest windows. The widths were judged on 2027-01-01 from pictures of each view at its limit.
reviewed: 2027-01-01
---

| Choice | Why |
| --- | --- |
| The least width of a view is a fixed number in the code (`Screen.least_view` in `apps/window/app/src/window/narrow.blood`) | One that followed what you drag or hide in the view would bring the terminal and take it away under the pointer. |
| The terminal has a least width too | A page that is just wide enough for a workflow would otherwise show both, and neither could be used. |
| Where both fit, the edge between them stops at the least width of each | Half of a page that is just wide enough is too little for a workflow. |
| What you choose goes before the room, until you open another view | The room is only the default. Only the whole page for a view stays, also for the next one: that is asked for to read, not for one view. |
