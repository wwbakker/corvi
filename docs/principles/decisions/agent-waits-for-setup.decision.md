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
reviewed: 2026-12-20
---

`openOnceSetUp` (`apps/server/src/change-workflow/server/held-start.ts`) holds the window; a held agent
counts as working for the power rule, and for its slot when the orchestrator started it. The title row shows the wait,
and the user can start the agent now or drop it (`startHeldNow`, `dropHeldStart`). A server that
stops drops the starts it holds. After a failed setup, or at the limit, `renderWorkflowStep` says so.

A container is an environment of its own: the first agent started in one sets it up first
(`setUpAgentEnvironment`), once per worker and container profile, and then waits here like any
other. Which were set up is written beside the change's record, because a worker forgets its ended
sessions when it restarts. This machine itself is set up when the change is made, never again.

## Rules

- [Scripts and prompts](../../manual/configuration.md#scripts-and-prompts)
