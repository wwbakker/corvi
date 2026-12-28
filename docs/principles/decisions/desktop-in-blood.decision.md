---
summary: "A second desktop window is written in Blood: a client of the server, beside the web interface and the Electron window."
from:
  - id: innovation
    because: "A native window was tried in full while nothing depends on it, so what it gains is measured and not guessed."
  - id: joy-and-craft
    because: "It opens and answers sooner and uses a fraction of the memory, and that is felt all day."
context: >
  Blood draws a whole interface natively, and has a terminal pane, on macOS and Linux. The phone app and the terminal host are
  written in it already. The user looks at both windows before deciding which one stays the main one.
reviewed: 2026-12-28
---

| Decision | Reason and boundary |
| --- | --- |
| The window (`apps/desktop-blood`) speaks the API that the page speaks, and the server does not know which of the two asks | One server, one set of rules, and either window can be left out. [React](react.decision.md) and [Electron](typescript-electron.decision.md) stand as they are: other computers and phones need the page. |
| What it shows and what it may do follow the page; `docs/manual/install.md` lists the differences | Two interfaces are worth having only when the one you happen to open can do your work. |
| `core` has no drawing and no I/O, and every structure in it is compared with `packages/contracts` by a test | Blood cannot import the TypeScript contracts. A change of the API fails a test here, not a window later. |
| Most tests press the drawn controls without a window | They take seconds for the whole interface. `src/drive.ts` uses the real window for what only that has. |
| On Linux, helpers of the desktop do what Blood's toolkit does not: `notify-send`, `wl-paste`, `xdg-open` | Those are missing in its Linux half only, and each is one program with one job. |

## Leaving Blood

Nothing depends on this window. If the language stops being kept up, `apps/desktop-blood` is removed and the page and the
Electron window go on.
