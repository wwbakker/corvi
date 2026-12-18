---
summary: "A separate terminal host process owns every pty and outlives server restarts; every terminal — shell, script run or subagent — is a host session."
from:
  - id: joy-and-craft
    because: "A server restart is routine during development and must not end the user's shells and agents."
  - id: simplicity
    because: "One substrate for every process replaces tmux, its socket, its cleanup and its install step."
context: >
  Corvi's server restarts often during development, while shells and agents run for hours. tmux had
  been the substrate and was a second system to install, configure and clean up.
reviewed: 2026-12-18
---

Status: accepted and implemented. Supersedes the tmux-era line in
[the technology baseline](technology-baseline.decision.md); tmux is no
longer part of the product.

| Decision | Reason and boundary |
| --- | --- |
| Corvi owns the pty through a separate **terminal host** process, one per state directory, adopted across server restarts | A server restart is routine during development and must not end the shells. The host outlives the server, so reattaching is the normal path rather than a special one. The host runs on Node; Bun never delivers pty output. |
| The page renders the session with xterm.js and the server owns the headless screen | One process owns the pty, the other owns the screen. After the server-owned-screen pivot, the server keeps a headless emulator per session, so it does pay screen memory and parse CPU; see [server-owned screen state](server-owned-screen.decision.md). |
| Every terminal is a **host session**, not only interactive shells: action runs and subagents are the same substrate | One model for starting a process, writing to it, resizing it and ending it. A subagent's harness session is keyed by its directory and pinned by `--session-id`/`--session`, so reopening resumes it. |
| A persisted **window registry** owns order, labels and the active flag; the backing id is the host session id | The product's arrangement is not the substrate's. A restart rebuilds the list from the live sessions without losing labels or duplicating windows. |
| Discovery is session **metadata** (`change`, `window`, `subagentId`), read back with the host list | The old `@subagent_id` pane option was write-then-read with no owning process once the pane was gone; session metadata travels with the session's whole life. |
| A host whose identity differs is **reported, not replaced**; only the user's restart ends one | The host holds every shell, agent and action run, and one host serves every checkout that shares the state directory. Provenance (checkout, build) is not a compatibility fact — the protocol is — so a mismatch is something to say, and the restart is a question in the navigation column's bottom row. Replacing an empty host would be free, and is still not done: "empty now" is a moment, and a rule that replaces on it is a rule that can end a turn. |
| Remove tmux, its install requirement, its config surface and its pane options | Nothing produced tmux windows once subagents moved; keeping it would keep a second substrate, its socket, its cleanup and its install step alive for no caller. |

The host protocol is newline-JSON over a unix socket with a token and an owner record; the socket
and the window registry live under the Corvi state directory. `CORVI_HOST_RUNTIME` is the test
seam that points the server's host client at a Node runtime.

**Boundary.** This is process survival, not machine-reboot restore: a reboot loses the host and
its sessions. The screen state is separate (see
[server-owned screen state](server-owned-screen.decision.md)). One hub serves one live client; splits
and multi-client are separate later decisions.
