---
summary: "Every session runs on the server's machine, as its user; running work elsewhere comes back one part at a time, each in daily use before the next."
from:
  - id: simplicity
    because: "Every feature that touches files or processes otherwise has to ask where they are."
  - id: innovation
    because: "One small part in daily use teaches more than five half-finished ones."
context: >
  A first version did other machines, containers, pools with queues and moving a change's files all at
  once. None of it was finished enough to rely on, and it was removed.
reviewed: 2026-12-25
---

| Decision | Reason and boundary |
| --- | --- |
| A shell, a script and an agent all run in the one [terminal host](terminal-host.decision.md), beside the change's files | A path means the same thing everywhere, so reading a file is reading a file. |
| Running work somewhere else is added **one part at a time**, and the next part starts when the one before works well in daily use | Each part decides something the others build on: where files live, what a session may reach, who waits for whom. |

**Boundary.** A [remote workspace](remote-access-tailscale.decision.md) is another Corvi with its own
changes, which this one shows. Its work runs on its own server's machine.
