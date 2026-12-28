---
summary: "Every terminal counts the columns of a character by grapheme cluster: an emoji takes two, of however many characters it is."
from:
  - id: server-owned-screen
    because: "The server's screen is sent to a renderer again, and stays the same only when both count alike."
  - id: joy-and-craft
    because: "The interfaces of agents count like this, so their boxes and full lines close where they should."
context: >
  xterm.js by itself counts `✅` as one column and the Blood window's terminal as two. xterm's grapheme add-on calls itself experimental.
  Shells such as zsh count single characters, so `❤️` is one column to them.
reviewed: 2026-12-28
---

| Decision | Reason and boundary |
| --- | --- |
| The server's screen (`packages/terminals`) and the page's terminal (`packages/ui-terminal`) load `@xterm/addon-unicode-graphemes` | A line that fills its row in one and not in the other wraps when the screen is sent again, and everything under it moves. |
| Not `@xterm/addon-unicode11` | It has `✅` right, and counts `👍🏽` as four columns: it adds up the characters of a cluster. |
| Version 0.5.0-beta.334 on both sides, also beside the server's released xterm | 0.4.0 counts the emoji of the last years (`🫠`) as one column. The page's other packages are of that beta line too: see [xterm-beta](xterm-beta.decision.md). |
| `apps/desktop-blood/terminal/src/widths_tests.blood` lists texts with their widths | Blood's own terminal is tested against the list, and `apps/desktop-blood/test/widths.test.ts` tests the server's screen against the same one. |
