---
summary: "Corvi stays on React, Node/Electron, Git, node-pty/xterm.js and file-backed storage; a major upgrade or a storage change is a decision of its own."
from:
  - id: simplicity
    because: "One known stack, changed one deliberate step at a time, keeps every change small enough to reason about."
context: >
  The structural refactor into packages is complete and the Effect 4 upgrade has landed. The
  terminal substrate is Corvi's own host process, not tmux.
reviewed: 2026-12-18
---

Keep React, Node/Electron, Git, node-pty/xterm.js, and file-backed storage. The Effect 4 upgrade is a completed separate decision; further major upgrades and storage changes remain separate decisions. The terminal substrate is Corvi's own host process; see [the terminal host](terminal-host.decision.md).
