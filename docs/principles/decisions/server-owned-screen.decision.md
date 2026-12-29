---
summary: "The server keeps the screen of each terminal; a client gets what draws it, and then the bytes as they come."
from:
  - id: terminal-host
    because: "The server can follow a terminal without anybody looking, so it can keep the screen as it is."
  - id: joy-and-craft
    because: "Going back to a busy full-screen program has to show it exactly as it is, not a torn redraw."
context: >
  Full-screen programs (pi, Claude Code) print movements of the cursor for hours, without a pause at which a client could
  take a picture of them.
reviewed: 2026-12-28
---

How it works is in the [terminal architecture](../../guides/terminal-architecture.md) and in
`apps/server/terminals/src/wall.blood` and `screen.blood`.

| Decision | Reason and boundary |
| --- | --- |
| A terminal is followed from the first look at it until it ends | One that nobody looks at costs nothing. What it printed before is still at the host. |
| Screens are written down while they change, and when the server stops | What stands above a screen survives a restart, also what the host does not have any more. |
| When the host lost a part, the stored screen is kept and the rest comes on top | Beginning anew would lose the rows for which it is stored. It can look torn until the program draws again. |
| After that the terminal gets another size for a moment | That asks a program to draw. pi and opencode were measured not to, right after their start. |

## Trade-off

Memory, for each terminal that was looked at. When that is too much, write down and release the one that was looked at the
longest ago: it is followed again when somebody looks.
