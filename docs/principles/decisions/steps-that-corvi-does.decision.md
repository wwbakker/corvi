---
summary: "A workflow step can be a script or an action that Corvi runs; it runs once per arrival, and a failure nobody planned for waits for the user."
from:
  - id: simplicity
    because: "One way to run something replaces a field for each thing that Corvi can do."
  - id: native-agent-based-development
    because: "What needs no judgement should not cost an agent's turn, nor depend on it."
context: >
  The ticket of a change had to move when its work began, and no step but one with a prompt could be in a workflow.
reviewed: 2027-01-01
---

| Decision | Reason and boundary |
| --- | --- |
| A step has one action, which its file names by its own key: `prompt`, `script` or `action`, or instructions | Who does it follows from that. A kind beside a name were two fields that could say different things. |
| A prompt goes to the change as text, and a script stays a name | The text can be edited in the change, as of a step file. A script is approved as its file is. |
| The run is written in the workflow's history before it begins | A server that stops in between does not run it twice. It can then not have run at all, which is told as a failure. |
| The ways out are `ok` and `failed`, and no others | They are all that an exit code says. A step that has to choose is one for an agent. |
| Without a way out for `failed` the workflow waits for the user | Going on would hide it, and trying again by itself could go on for ever. |
| A script runs in a window of the change | It can be read, answered and stopped there, as every other script. After a failure it stays until the step runs again, as the workflow keeps only how it ended. |
| A script of the project needs the user's approval | Nobody clicks on it ([approvals](approve-what-runs-by-itself.decision.md)). |
| A circle of only such steps is refused | Nothing in it would ever stop it. |
| `start-ticket` is the only action | It is the one that the phases did. Another one comes when a workflow needs what no script can do. |

What runs a step is in `apps/server/change-workflow/src/running.blood`, and what each way out does to the workflow in `moves.blood` beside it.

## Rules

- [Steps that Corvi does](../../manual/changes.md#steps-that-corvi-does)
