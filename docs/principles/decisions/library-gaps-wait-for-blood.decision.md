---
summary: "What Blood's UI library cannot do yet waits for Blood; Corvi keeps no patched copy of it."
from:
  - id: simplicity
    because: "A patched UI library has to be merged again with every release, and Blood releases almost daily."
  - id: corvi-in-blood
    because: "Corvi is pinned to one released Blood, which every computer downloads. A copy of our own would have to be built and kept for each system."
context: >
  Blood 0.0.28, on 2026-12-31. Upstream has an open issue for each gap in the table, and for some a patch by others that is not merged.
  Rethink it for a gap that is closed upstream, or that stays open for long and hurts daily.
reviewed: 2026-12-31
---

| What the window cannot do | Why | Upstream |
| --- | --- | --- |
| Take files that are dropped, on any system | Blood only reserves the name, and refuses every drop under Wayland | #166, #12239, #12699, #13153 |
| Be larger than 160% on Linux | Its limit there | #8781, patch #13168 |
| Chinese, Japanese and Korean on Linux | It has one font to fall back on, without those letters. The boxes were accepted on 2026-12-29 | #2861 |
| Coloured emoji on Linux | It draws no coloured letters there | Merged in #13225, after 0.0.28 |
| Screen readers on Linux | Its adapter is not finished, and is off | #173 |
| Input methods under Wayland | The package lacks the generated files of the protocol | #174 |

What Corvi can do beside the library it does do, such as [the helpers of the desktop](corvi-in-blood.decision.md) and a font with
its own symbols.

## Rules

- [Install: what the window does not do](../../manual/install.md#what-the-window-does-not-do)
