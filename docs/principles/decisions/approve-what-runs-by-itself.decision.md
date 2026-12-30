---
summary: "What a project runs without a click runs only when the user approved that very text on the computer that runs it."
from:
  - id: cron-in-prompts-and-scripts
    because: "A file in a project can start an agent or a command as the user, at a time when nobody looks."
  - id: local-reasoning
    because: "What runs here is what somebody here has read, whatever happened to the project elsewhere."
context: >
  A project can be cloned from an address and is brought up to date without asking, so whoever can write to its
  repository could otherwise run anything on every computer that has it.
reviewed: 2026-12-29
---

| Decision | Reason and boundary |
| --- | --- |
| An approval is for the hash of the whole file | Every field can change what a run does. There is no list of harmless fields to keep right. |
| It is kept beside the memory of the runs, on that computer | In the project it would travel along with what it has to stop. |
| It covers what runs at a time, a project's script with `onCreate`, and **Run now** | An agent can ask for a run too. A script or prompt that is picked from the menu needs none, and neither does one that an agent runs with the `script` or `prompt` tool: it could run the same command in its own terminal. |
| It covers every query script, also one of the workspace | Opening a page runs it, so nobody clicks. One of a workspace is approved once for all its projects: it is one file on this computer. |
| There is no command and no tool for it | An agent that writes a schedule must not be the one that approves it. |
| Saving in the schedule's dialog approves what was saved | The user has just written it, and asking again teaches them to click without reading. |
| The view shows the file with what is invisible written out, and an approval names the version that was shown | Otherwise somebody approves what they did not see. |

This does not hold against an agent on the same computer, which runs as the user and can write the approval itself. It is
also no approval of what a file leads to: another script that it starts, `PROJECT.md`, or the harness profile of its agent.

The check is `is_approved` in `apps/server/scripts/src/approvals.blood`.
