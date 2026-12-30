---
summary: "The agent started with a change opens only once the change's setup scripts have ended, or after a time limit, and is told what is not done."
from:
  - id: native-agent-based-development
    because: "An agent should find a worktree it can build and test in, rather than race the setup or run it a second time."
  - id: simplicity
    because: "Only opening the window waits, in memory: what refuses a start still refuses it at once, and nothing pending is stored."
context: >
  Setup (`onCreate`) scripts run in terminal windows of their own and may never end, the terminal host
  keeps how a session ended, and an agent reads `workflow step` on arriving at every step.
reviewed: 2026-12-19
---

The `Lounge` (`apps/server/change-workflow/src/starts.blood`) holds the window; a held agent
counts as working for the power rule, and for its slot when the orchestrator started it. The Workflow view shows the wait,
and the user can start the agent now or drop it (`Starts.start_now`, `Starts.drop`). A server that
stops drops the starts it holds. After a failed setup, or at the limit, `step_guide` says so, at every
step until the script is run again through Corvi and ends well: the terminals are the only record of a setup, so what
was set up by hand is not known.

## Rules

- [Scripts and prompts](../../manual/configuration.md#scripts-and-prompts)
