---
summary: "What a project runs without a click runs only when the user approved that very text on the computer that runs it."
from:
  - id: schedules-are-records
    because: "A file in a project can start an agent or a command as the user, at a time when nobody looks."
  - id: local-reasoning
    because: "What runs here is what somebody here has read, whatever happened to the project elsewhere."
context: >
  A project can be cloned from an address and is brought up to date without asking, so whoever can write to its
  repository could otherwise run anything on every computer that has it.
reviewed: 2026-12-31
---

| Decision | Reason and boundary |
| --- | --- |
| An approval is for the hash of the whole file, and of a workflow with its steps written out | Every field can change what a run does, and so can a step in a file of its own. There is no list of harmless fields to keep right. |
| It is for the file, not for the schedule | When and how often it runs is set on this computer, by the user. What runs can come from elsewhere. |
| It is kept beside the memory of the runs, on that computer | In the project it would travel along with what it has to stop. |
| It covers what runs at a time, a project's script with `onCreate` or that a step of a workflow runs, and **Run now** | An agent can ask for a run too. A script or prompt that is picked from the menu needs none, and neither does one that an agent runs with the `script` or `prompt` tool: it could run the same command in its own terminal. |
| It covers every query script, also one of the workspace | Opening a page runs it, so nobody clicks. One of a workspace is approved once for all its projects, as a prompt or a script that a schedule starts: it is one file on this computer. |
| A workflow of the workspace is approved for each project | A project can have steps of its own in it, so what runs is not one text. With one approval, two projects would undo each other's. |
| There is no command and no tool for it | An agent that writes what a schedule starts must not be the one that approves it. |
| Saving in the schedule's dialog approves what it shows, and only a version that was shown | The user has just read it, and asking again teaches them to click without reading. |
| The view shows the file with what is invisible written out, and an approval names the version that was shown | Otherwise somebody approves what they did not see. |

This does not hold against an agent on the same computer, which runs as the user and can write the approval itself. It is
also no approval of what a file leads to: another script that it starts, `PROJECT.md`, or the harness profile of its agent.

The check is `is_approved` in `apps/server/scripts/src/approvals.blood`.
