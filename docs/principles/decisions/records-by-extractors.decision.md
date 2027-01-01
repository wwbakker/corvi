---
summary: "What Corvi measures is a record in a plain file for each kind and day, made by extractors that are part of Corvi."
from:
  - id: plain-files-on-disk
    because: "Any program can read a line of JSON, so a question that Corvi did not think of needs no change to Corvi."
  - id: event-log
    because: "The same form has proved itself there. It is apart from it, because a trend needs longer than an event is kept."
context: >
  Agents clean up their own sessions after a while, and the history of a CI costs requests of an hour's limit. What
  is not written down in time cannot be asked later.
reviewed: 2026-12-30
---

| Decision | Reason and boundary |
| --- | --- |
| Extractors read what is there already: sessions of agents, the histories of workflows, and the CI and merged pull requests by `gh` | Nothing has to be wrapped or reported, and the past is there on the first day. |
| An `id` made of its source keeps a record from being there twice | A look can be cut off anywhere and be done again, and two servers can share the folder. |
| Of a command only its name is kept | A command can have any secret in it. What is not kept cannot leak, and a name is enough to compare. |
| What is not known is left out, and counted on the page | A guess, such as 0 seconds, would be in every median. |
| A job that got no runner is `not-started`, and so is its run when nothing else went wrong | GitHub calls the run failed, but nothing ran. Its time was waiting, not work. |
| Tokens are a record for each answer of a model, and never a sum | What was added to a sum before is not known when a look is done again, and the same answer is in several files. |
| A step waited for the user only when something written down says so, and that is a part of how long it took | An agent that stopped in its terminal looks the same as one that works. |
| A record names what it ran in, and a project finds it by its repositories too | Most work is older than the project it belongs to. |
| The change of a CI run or a pull request is found by its branch when records are read, and not written in them | A record says only what its source said, and the past has its changes too. |
| Records are kept for 400 days | A month can be compared with the same one a year before. |

A new kind of record is an extractor in Corvi. A user's own extractor would be a program that runs by itself for a long time, and
nobody has asked for one.
