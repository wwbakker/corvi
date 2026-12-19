---
summary: "A headless xterm per session on the server owns the screen; the page is only a renderer that receives a snapshot and then the live bytes."
from:
  - id: terminal-host
    because: "The server is the one participant always attached to a host session, so it can keep the screen current."
  - id: joy-and-craft
    because: "Returning to a busy full-screen program must show it exactly as it is, not a torn redraw."
context: >
  Full-screen TUIs (pi, Claude Code) stream incremental, cursor-addressed output for long stretches.
  A headless screen costs about 12 bytes a cell; at the default 5,000-row scrollback that is roughly
  7–15 MB a session.
reviewed: 2026-12-18
---

When the page owned the screen, a snapshot could only be taken while output paused. A full-screen
program that never pauses was never captured, and returning to it replayed cursor-addressed bytes
onto a blank screen. How the screen works now is in
[terminal architecture](../../guides/terminal-architecture.md) and in the comments of
`packages/terminals/src/node/server/` (`session.ts`, `screen.ts`, `snapshots.ts`).

| Decision | Reason and boundary |
| --- | --- |
| The screen is created with its host window and stays warm until the session ends | A window nobody has looked at (a subagent, a script run) is current when a page arrives. |
| Screens are persisted while they change, and on shutdown | Scrollback survives a Corvi restart past the host's 4 MiB replay ring. |
| When the host's ring no longer reaches back to the stored screen, the stored screen is kept and the ring's bytes land on top | Starting clean would lose the deep history the store exists for. The cost is a view that can look torn until the program's next full paint. |
| After such a gap the pty is resized by one column and back, to ask for a repaint | Best effort only: pi and opencode at startup were measured to emit nothing for it (`scripts/bench/probe-sigwinch.ts`). A working agent was not measured. |

## Trade-off

Memory, and time on the event loop. A warm screen costs about 6.5–7 MiB in the server, plus up to
4 MiB of replay in the host, and serializing a changed one takes about 20 ms every 5 seconds. There
is no cap on warm screens. Add one when their summed estimate (`CORVI_TERMINAL_TRACE=1`) passes
about 256 MiB, some 36–40 screens: persist and release the least recently viewed one nobody is
looking at. Before relying on that, measure a working agent, since a program that does not repaint
would come back torn. Spreading the writes over several ticks is the matching fix for the time.
