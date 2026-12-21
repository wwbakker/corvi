---
summary: "A separate terminal host process owns every pty and outlives server restarts; every terminal — shell, script run or subagent — is a host session."
from:
  - id: joy-and-craft
    because: "A server restart is routine during development and must not end the user's shells and agents."
  - id: simplicity
    because: "One substrate for every process, its socket, its cleanup and its install step."
  - id: innovation
    because: Allows corvi to be restarted and updated while sessions contonue to run.
context: >
  Corvi's server restarts often during development, while shells and agents run for hours.
reviewed: 2026-12-18
---

| Decision | Reason and boundary |
| --- | --- |
| A separate **terminal host** process owns the ptys, one per state directory, adopted across server restarts | Reattaching is the normal path rather than a special one. The host runs on Node; Bun never delivers pty output. |
| Every terminal is a **host session**: shells, script runs and subagents alike | One model for starting a process, writing to it, resizing it and ending it. |
| A persisted **window registry** owns order, labels and the active flag | The product's arrangement is not the substrate's. A restart rebuilds the list from the live sessions without losing labels or duplicating windows. |
| Discovery is session **metadata** (`change`, `window`, `subagentId`) | It travels with the session's whole life, so a restarted server finds its windows again. |
| A window's record names its **worker** and backend; a record whose worker cannot be asked is kept | The host is one worker of a pool the server holds, today only this machine's. A worker that does not answer has not lost its sessions, so its windows stay until it answers without them. |
| A host whose identity differs is **reported, not replaced**; only the user's restart ends one | One host serves every checkout that shares the state directory, and replacing it ends every shell and agent inside. Checkout and build are provenance; the protocol is the compatibility fact. Even an empty host is not replaced: "empty now" is a moment, and a rule that acts on it can end a turn. |

**Boundary.** This is process survival, not machine-reboot restore. The screen is a separate
decision: [server-owned screen](server-owned-screen.decision.md).
