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
| A worker's **own login is never used** for a change's agent, even when the program is installed and logged in there | Which programs a worker has is still listed, for when state can be delivered. |
| Until state can be **delivered** to another machine and conversations brought back, an agent (and a subagent) asked for on a worker of another machine is **refused** (`AgentStateNotDelivered`) | Shells and scripts run there. A shell there gets Corvi's generated directories copied, but the links in them lead to the server's home and are not followed. |

**Not built.** Delivering state needs each agent program to say how its state is moved to another
directory, and a way back for the conversations it writes. Neither is here.

## Rules

- [A worker holds the sessions](./worker-host.decision.md)
- [One home per checkout](./one-home-per-checkout.decision.md)
