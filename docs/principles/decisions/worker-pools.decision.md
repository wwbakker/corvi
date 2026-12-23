---
summary: "A machine has pools, which limit how many sessions work and how many are open in it, for every workspace that may use it; work that is asked for waits for a slot, and what the user opens never does."
from:
  - id: simplicity
    because: "A machine, its pools and an ordered list per workspace say everything about where work runs; what is live is counted, and only what waits is stored."
  - id: joy-and-craft
    because: "A user is never told to wait for their own terminal."
  - id: native-agent-based-development
    because: "Agents start more work than a machine can hold, and nobody is there to hold them back."
context: >
  Agents start subagents and scripts, on this machine, in containers and on other machines, and nothing
  limited how many ran at once. Pools were first a workspace's own, each over a target with labels: every
  workspace then had limits of its own on the same machine, and a pool said nothing about what the machine
  could take.
reviewed: 2026-12-23
---

| Decision | Reason and boundary |
| --- | --- |
| A pool belongs to a **machine** and has **two limits**: working (`active`) and open (`total`) | What a machine can take is the machine's, whichever workspace asks. A waiting agent costs memory and little else, a working one costs the machine and the usage limit: one number would be wrong for one of them. |
| A machine always has **a first pool** | Without settings it is the machine by its own name and without limits, so there is no second way of being placed: naming a machine is naming its first pool. |
| A workspace **lists the pools it may use, in order** (`runsOn`); there are no labels and no matching | The list is access and preference in one, and the first is where work goes. A label had to be set on one page and matched on another to say what a name says. |
| A machine that is added is **nobody's until a workspace is chosen**, and adding one asks | It gets the workspace's code and its agents' logins. |
| A session's pool is **recorded with its placement**; one whose pool is gone counts in the machine's first | Limits can change under what runs. No session is ever outside every pool. |
| A machine that **several Corvis** use keeps the pools itself, in one file on it: what they are, and how much each Corvi holds | A limit is about the machine, so neither server can own it, and the machine is there whichever of them runs. The program that connects it (`corvi-worker`) answers for the file; a server's config has a copy, to show and place by while the machine is away. |
| Each Corvi says **all it holds**, every few seconds, and takes a place **under a lock** on that file | Nothing has to be given back, so a crash leaves no slot taken for good: the next count puts it right. A count that is a day old, or from before the machine started, is not believed. |
| A change to the pools on one side **stands on both**; when both changed, that of the machine's own Corvi does | Told by what the two were when they last agreed. |
| Work for a machine that is **away waits**, as for a full pool; what can never run there is refused | A laptop that sleeps is no error of whoever asked, and an agent has nobody to ask again for it. |
| Only **new work that was asked for** waits: a script run and a subagent start through the command line or a tool | What the user opens counts and is never refused, so a pool can be over its limits. A session that wakes up is not held back: it was never queued. |
| The queue is **the change's own files**, and the server that owns the workspace is the only one that reads it | A restart loses nothing. Two Corvis at one machine share its places, not their queues: between them there is no order. |
| A read that fails **admits nothing** | An unreadable host is not an empty pool. |
| The **orchestrator** keeps its own limits | It counts changes, a pool counts sessions. |

## Trade-off

An agent parked in `subagent await` gives its working slot free but stays open, so a pool filled with
such agents cannot start what they wait for. Corvi does not go past the limit by itself, since it is
the user's: it says the pool cannot move, to them and to the agent that waits, and **Start now** goes past
the limits.

## Rules

- [Machines and pools](../../manual/configuration.md#machines-and-pools)
- [Workers](./worker-host.decision.md)
