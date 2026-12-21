---
summary: "An agent runs with the login, profile and conversations of the change's workspace, wherever its session runs; a worker machine's own are never used."
from:
  - id: native-agent-based-development
    because: "The agent a change gets is the one its workspace configures: the same account and the same profile on every machine, and a conversation that can be resumed from any of them."
  - id: local-reasoning
    because: "Which account an agent used is answered by the change's workspace alone, never by which machine happened to be picked."
context: >
  A change started on one machine can ask for a worker on another, which may have its own agent
  programs installed and its own accounts logged in.
reviewed: 2026-12-21
---

| Decision | Reason and boundary |
| --- | --- |
| An agent's state comes from the **server**: what each agent program names as its own (`stateOnMachine`) on the server's machine, under the change's workspace | A container on this machine gets those paths mounted. |
| A worker's **own login is never used** for a change's agent, even when the program is installed and logged in there | The program itself is the worker's: which ones it has is listed. |
| On a worker of **another machine** the state is **carried**: each harness says how its state is laid out in a directory of its own (`stateAway`: what goes, the variables that point the program there, how its sessions are filed), and the server makes that directory, copies it under the worker's root and names it to the pane | It goes the first time an agent of that harness is opened during a stay of the change's checkouts there. What goes is the login and the user's own settings, and the sessions that ran in the change: never every session, never plugins whose records name this machine's paths. |
| **Sessions travel with the change**, like its checkouts: the ones that ran in the change go, filed and rewritten as sessions of the directory there, and all of them come back as sessions of the directory here when the checkouts do | So a conversation is resumed on whichever machine the change is on, and archiving finds it here. A worker that is given up loses the conversations held there since, as it loses the work. |
| A **login the program renews** is one file two machines write. While a change is away, whichever machine wrote it last is copied to the other, this machine's when both did | Looked at every half minute and when the change returns. Two programs that renew the same login in the same half minute can still leave one machine logged out: log in again here. |
| The copy on the worker is **removed** when the change's checkouts return, and when a worker that still answers is given up | A login is not left on a machine where nothing of the change runs. A revoked or unreachable worker keeps its copy: revoke the login itself if that machine is not yours any more. |
| A harness that **cannot be pointed at a directory** says `"none"`, and its agent is **refused** there (`AgentStateNotDelivered`) | Shells and scripts run there. Today only Claude Code is carried: Antigravity finds its state from the home directory alone, opencode through XDG's variables and one database for every directory, and pi's agent directory is generated with links into this machine's. |

**Not verified.** No second machine was used: the tests run a worker as a separate process with a
stand-in `claude`. A server on macOS keeps Claude Code's login in the keychain, not in a file, so
it has no login to carry; a worker on macOS is expected to read the carried file, which was not
tried.

## Rules

- [A worker holds the sessions](./worker-host.decision.md)
- [One home per checkout](./one-home-per-checkout.decision.md)
