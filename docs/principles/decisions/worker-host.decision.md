---
summary: "A worker holds a change's sessions and says what it can run them on; the server decides where each runs and refuses by name what it cannot place."
from:
  - id: simplicity
    because: "One scheduler answers where a session runs, from a target and what the workers say of themselves, and it never falls back."
  - id: local-reasoning
    because: "A worker knows sessions and nothing of changes: what a session is given is stated by the server that opens it."
context: >
  A change's terminals, script windows and subagents ran on the machine the server is on, as that
  user. They are about to run in containers and on other machines too.
reviewed: 2026-12-23
---

| Decision | Reason and boundary |
| --- | --- |
| A **worker** is the process that holds sessions (`@corvi/workers`); the server holds a pool of them, and the one on its own machine is `local` | The terminal host already outlived the server and owned the ptys. Giving it a name and a list of what it has is what lets a second one exist. |
| A worker says its **backends**: `host` always, `container` only while a container runtime answers | What a worker can do is a fact about its machine, asked there. A runtime that is installed later is found without a restart. |
| Where a session runs is a **target** laid together level by level: the global settings, the workspace, the change, a script's or a subagent profile's own word, the request | Each level states only what it cares about (a container for one script, a machine for one change), field by field. The machine is named by one of its [pools](./worker-pools.decision.md). A backend and a container profile are one choice, so a level that names a profile gets a container whatever a level above said. |
| The **scheduler is pure** and **never falls back** (`@corvi/terminals/placement`) | A session that asked for a container and quietly ran on the host would be working on the wrong system without anybody knowing. Every refusal has a name the page and the command line can say: no such machine, one the workspace may not use, no such backend, a checkout that cannot go there, no such container profile, a target that names the host and a container profile at once. |
| What is **impossible is refused**, and what is only full waits | A [pool](./worker-pools.decision.md) limits how much runs in one place. Waiting would not make a missing worker or profile appear. |
| A checkout that is **not a clone** runs only on the local worker's host | A linked worktree and a checkout in place depend on a repository outside the change's directory, which a container and another machine do not have. |
| What a session needs **of the machine is asked there**: a worker without git or `tar` does not start, and a subagent whose program is not on the worker's `PATH` is refused | Found out later, it is a window that closes at once, or a change's files on a machine they cannot be brought back from. |
| The server states a session's **environment**; a worker's own environment is never the base for a container | The local worker may be older than the server, and an image has its own `PATH`. What Corvi sets for a pane is the same wherever it runs. |

**A worker on another machine** is the same process there, with a small program beside it
(`@corvi/worker`) that dials the server: two WebSockets to one path, one carrying the worker's own
protocol as bytes, one carrying file and command requests both ways. The worker connects out, so it
needs no open port. It is **paired** like a device and holds a token that opens that one path and
nothing else; no other token opens it. Its id is the paired device's. The program
is kept running by a **service of the user's own service manager**, which it writes, starts and removes itself
(`join`, `leave`): a unit written by hand is a step that is got wrong, and nobody would know. The machine's own Corvi
starts it again when it was updated, as it would run the old program until the next login. A machine serves one
server, and a refusal that will not change ends the service and, once the machine is removed, takes it away. A session there reaches
Corvi's API through a socket of its worker, which forwards over the connection: it holds no
credential of the server, and is given the API a pane on the server's machine has, but for the
devices and the machines' settings. A worker is not a boundary either. The connection may drop: the sessions live on in the worker and the
server reads on from where it was. A change's files move with its sessions
([one home per checkout](./one-home-per-checkout.decision.md)), and so does the state of its agents
([agent state](./agent-state-from-the-server.decision.md)).

**Boundary.** A window whose worker cannot be reached is kept and shown as unreachable. A container
on a worker of another machine is refused. Ports of a session on another machine are not forwarded.

## Rules

- [Terminal host](./terminal-host.decision.md)
- [Worker pools](./worker-pools.decision.md)
- [A container is an environment](./container-is-an-environment.decision.md)
- [One home per checkout](./one-home-per-checkout.decision.md)
- [Agent state comes from the server](./agent-state-from-the-server.decision.md)
