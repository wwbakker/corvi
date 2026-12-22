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
reviewed: 2026-12-22
---

| Decision | Reason and boundary |
| --- | --- |
| An agent's state comes from the **server**: what each agent program names as its own (`stateOnMachine`) on the server's machine, under the change's workspace | A container on this machine gets those paths mounted. |
| A worker's **own login is never used** for a change's agent, even when the program is installed and logged in there | The program itself is the worker's: which ones it has is listed. |
| On a worker of **another machine** the state is **carried**: each harness says how its state is laid out in a directory of its own (`stateAway`: what goes, what points the program there, how its sessions are filed), and the server makes that directory, copies it under the worker's root and names it to the pane | It goes the first time an agent of that harness is opened during a stay of the change's checkouts there. What goes is the login and the user's own settings, and the sessions that ran in the change: never every session. What of the setup stays behind (a plugin, a hook's script, a package at a local path) is **named in the pane**. |
| The program is pointed there in a way **no other program of the pane notices**: its own variable (Claude Code, opencode), its generated directory remade for that machine (pi), or, where only a flag does it, a script of its name first on the pane's `PATH` (Antigravity) | Never `HOME` or XDG's variables, which would move every program. The script also serves an `agy` typed in the agent's pane; one typed in a plain shell there is that machine's own. |
| A program that keeps its login and sessions in **one database** (opencode) is **asked** for them on both machines, and the database is never copied | Two versions of the program never open one file, and other changes' sessions do not leave. A conversation that comes back replaces the one here, which is put back if that fails. |
| A login in the **worker machine's environment** (an API key, a token, another service's address) is taken out of an agent's pane, which gets the server's value or none | A key there would be used, and billed, before the carried login or beside it. Each harness states the names (`credentials`). A plain shell keeps that machine's environment. What cloud platforms are signed in with (`AWS_…`) is left: the project's own programs need it, so a provider reached that way is that machine's. |
| A login that is only in a **keyring** is asked for **once on the worker**, and Corvi keeps that one, in its own state, for later stays | Corvi does not read a keyring: that secret was given to another program. The kept login is never written where the program here would take it for its own. This is Antigravity where it finds a keyring, and Claude Code on macOS. |
| **Sessions travel with the change**, like its checkouts: the ones that ran in the change go, filed and rewritten as sessions of the directory there, and all of them come back as sessions of the directory here when the checkouts do | So a conversation is resumed on whichever machine the change is on, and archiving finds it here; Antigravity's is the exception (see Limits). A worker that is given up loses the conversations held there since, as it loses the work. |
| A **login the program renews** is one file two machines write. While a change is away, whichever machine wrote it last is copied to the other, this machine's when both did | Looked at every half minute and when the change returns. Two programs that renew the same login in the same half minute can still leave one machine logged out: log in again here. |
| The copy on the worker is **removed** when the change's checkouts return, when a worker is given up (at once, or when it connects again), and by the worker itself when the server refuses its token | A login is not left on a machine where nothing of the change runs. A machine that never runs the worker again keeps its copy: revoke the login itself if it is not yours any more. |
| A harness that **cannot be pointed at a directory** says `"none"`, and its agent is **refused** there (`AgentStateNotDelivered`) | Shells and scripts run there. Every harness Corvi has today is carried. |

**Limits.** An Antigravity conversation is **not gone on with** on another machine. Tried with a
signed-in agy 1.6.1: given a moved conversation it knew what had been said, but went on working in
the directory it began in, so its commands failed there and a file it wrote landed outside the
change. The pane says that the earlier ones stayed, and one made on a worker comes back as history,
opened by its id. The flag that moves Antigravity's state (`--gemini_dir`) is not in its help; a
test with the installed program fails if an update drops it.

**Verified** with a signed-in Claude Code 2.1.354, on a second worker of the same machine that had an
empty home and a made-up key in its environment: it opened without a question, answered on the
carried login, did not see that key, and used and added to its memory. The conversation was gone on
with here afterwards, and the worker kept no login.

**Not verified.** No second machine was used, and no signed-in pi, opencode or Antigravity on a worker: the tests run a
worker as a separate process with stand-ins for the agents, and ask the installed opencode (with a
made-up key) and agy (with none). So it was not seen that a real login renewed there works here, or
anything on macOS.

## Rules

- [A worker holds the sessions](./worker-host.decision.md)
- [One home per checkout](./one-home-per-checkout.decision.md)
