---
summary: "A change's checkouts live on one worker at a time, their home; every session of the change runs there, and they move between machines only as a whole, through the server."
from:
  - id: simplicity
    because: "One writer at a time needs no merge, no file locks and no sync protocol: a move is a copy that either happened or did not."
  - id: local-reasoning
    because: "Where a change's files are is one fact (its home), and every read of them, the server's git included, asks that one place."
context: >
  A worker on another machine has its own disk. An orchestrator, a developer and a reviewer of one
  change take turns on the same files far more often than they write them at once, and each must see
  what the one before left.
reviewed: 2026-12-22
---

| Decision | Reason and boundary |
| --- | --- |
| A change's clones have one **home**: this machine, or one worker on another. The checkout's spec in `change.json` names it (`home`), and the server's state says where the change is there | A session asked for on another worker is **refused** while a session of the change still runs on the home (`CheckoutBusyOnWorker`, naming how many). Nothing is ever written in two places. |
| A move is a **handover**, always through the server: the home's clones are copied whole to the server, then from the server to the worker that was asked for | Workers never reach each other. The server's copy is the last one handed over, so any worker, or none, can go on from it. |
| What travels is the clone **as git sees it**: tracked files, untracked files that are not ignored, and `.git` | Build output and dependencies stay behind: the next machine is another system and builds its own. Nothing is set up there by itself: the change's setup script is run there by whoever needs it. |
| The checkouts **come back by themselves** when the last session of the change on the worker ends | The server looks every few seconds. A worker that is not connected is left alone: its sessions may still live. |
| A return that fails is **tried again more and more slowly**, up to a minute apart | Each try copies the checkouts whole. Only a worker that connects again, or a session that runs there again, starts it over; what the user asks for never waits. |
| Text Corvi made for a session (a script, a prompt, a subagent's message, a workflow step) names the change's paths **as they are where it is read**, said as it is handed over | It is made and stored with the server's paths, and opening a window may move the home after the text was made. |
| While a change is away, the server's **git and file reads run on the home** over the worker's connection | The review, the file tree, reading and saving a file show the live files, not the server's older copy. Creating, moving and deleting files from the page are refused there for now. |
| The change's own files (`change.json`, the plan) stay the **server's**; a copy is given to the worker for its sessions to read, and only `PLAN.md` comes back | When both sides changed the plan, the newer stands and the other is kept as `PLAN.conflict.md`. |
| Everything that decides or changes a change's home (opening a session, the look that takes it back, giving up) takes its **turn**, one at a time per change | A session can never open in a copy that is being taken away. One that was still opening when the change left the worker is ended, and its opening refused. Removing a clone brings it home first. |
| A worker that will not return is **given up** by the user: its changes go on from the copy last handed over | What was done there since is lost, and the page says so before it asks. Revoking a worker does the same. |

**Only clones move.** A checkout in place or a linked worktree is tied to this machine's
repository: a change with one is refused on another worker (`CheckoutIncompatibleWithRunner`).

**Known limits.** A handover copies everything each time: nothing incremental. A server that stops
in the middle of one leaves the home where it was, and the copy is taken again. No second machine
can read a checkout while its home writes it.

## Rules

- [A worker holds the sessions](./worker-host.decision.md)
- [Clones are whole repositories](./self-contained-clones.decision.md)
