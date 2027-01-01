---
summary: "A change is open, completed or cancelled; where its work stands is its workflow's to say."
from:
  - id: simplicity
    because: "A fixed list of phases beside the steps said the same thing twice, and the two could disagree."
  - id: innovation
    because: "A workflow can be about any work, and not only about what is planned, built and verified."
context: >
  Every change was in one of four phases while it was open. The shipped steps each moved it to one, so the phase repeated the step;
  a workflow of other work had to borrow the words of building software.
reviewed: 2027-01-01
---

| Decision | Reason and boundary |
| --- | --- |
| A [step that Corvi does](steps-that-corvi-does.decision.md) starts the ticket, and nothing else of a phase is left | The ticket has to move when the work begins, and only the workflow knows when that is. |
| The work begins once, and can be begun by hand | A ticket that somebody moved on is not pulled back. A change without a workflow has a ticket too. |
| Scripts, prompts and profiles are offered in every change | The list of phases was the only reason to hide them. What is for a project alone says `usableIn`. |
| `Blocked` has no successor | What a change waits for is a question, a halt or a note, and each says why. |
| An open change has no state in its record, and the old words are refused there | The migration took them out. Passing over a word that is not known would hide a mistake. |

## Rules

- [Changes: names, state and ordering](../../manual/changes.md#names-state-and-ordering)
