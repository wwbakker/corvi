---
summary: "A list of the `corvi` command and the tools gives what is still open, and its last line says what it left out and how to get that."
from:
  - id: native-agent-based-development
    because: "What a list prints is context that an agent pays for, and nearly all of a long list is finished work."
  - id: local-reasoning
    because: "A short list that does not say that it is short is taken for the whole one."
context: >
  In one workspace on 2026-12-31 `corvi change list` printed 37 KB, nearly all of it completed changes, and
  `corvi feedback list` 77 KB, for 409 entries of which 19 were open.
reviewed: 2026-12-31
---

`--all` gives the finished ones too, and `--limit` caps the number. Asking for a state or a status is asking for just that, so
nothing is said of the others. With `--json` the value is as short, and the line is on stderr, so that a program still
reads one value.

The command leaves them out itself, as it has to count what it hides by state, by status and by `--limit`. The window asks the
server to ([finished-when-shown](finished-when-shown.decision.md)).
What the server leaves out itself, the changes and feedback of closed projects, is not counted.
