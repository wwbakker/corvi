---
summary: "A workspace's pools limit how many sessions work and how many are open in one place; work that is asked for waits for a slot, and what the user opens never does."
from:
  - id: simplicity
    because: "One server counts what is live and stores only what waits; a session's pool follows from where it runs."
  - id: joy-and-craft
    because: "A user is never told to wait for their own terminal."
  - id: native-agent-based-development
    because: "Agents start more work than a machine can hold, and nobody is there to hold them back."
context: >
  Agents start subagents and scripts, on this machine, in containers and on other machines, and nothing
  limited how many ran at once.
reviewed: 2026-12-22
---

| Decision | Reason and boundary |
| --- | --- |
| A pool is a **target with two limits**: working (`active`) and open (`total`) | A waiting agent costs memory and little else, a working one costs the machine and the usage limit. One number would be wrong for one of them. |
| A session's pool is **derived from its placement**, never stored | Changing the pools applies to what already runs, and no record can disagree with it. The first pool that fits is the one. |
| Only **new work that was asked for** waits: a script run and a subagent start through the command line or a tool | What the user opens counts and is never refused, so a pool can be over its limits. A session that wakes up is not held back: it was never queued. |
| The queue is **the change's own files**, and the server that owns the workspace is the only one that reads it | A restart loses nothing, and work asked for from two computers shares the slots. Nothing is synchronised between servers. |
| A read that fails **admits nothing** | An unreadable host is not an empty pool. |
| The **orchestrator** keeps its own limits | It counts changes, a pool counts sessions. |

## Trade-off

An agent parked in `subagent await` gives its working slot free but stays open, so a pool filled with
such agents cannot start what they wait for. Corvi does not go past the limit by itself, since it is
the user's: it says the pool cannot move, to them and to the agent that waits, and **Start now** goes past
the limits.

## Rules

- [Worker pools](../../manual/configuration.md#worker-pools)
- [Workers](./worker-host.decision.md)
