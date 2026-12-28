---
summary: "One file says the shape of everything that crosses the server's API, and the tests of the server and of each client are held to it."
from:
  - id: local-reasoning
    because: "What crosses a boundary is written down at the boundary, and not in what each side happens to read."
  - id: simplicity
    because: "One description cannot drift from another one, and it needs no generated code in any language."
context: >
  The window, the phone, the command line, agents and other Corvis of other versions use the API. The window and the phone
  each have their own types for the parts that they read.
reviewed: 2026-12-28
---

| Decision | Reason and boundary |
| --- | --- |
| `apps/api/shapes.json` has every request and answer | Data, not code: the TypeScript tests read it, and a client in any language can be held to it. |
| It is checked by the tests, and not while Corvi runs | The server checks what comes in by itself, with a sentence for who sent it. |
| A client skips what it does not know | Versions differ: a phone is updated later than its computer. |
| A refusal says what is wrong, and its status is given where it is made | The server has one kind of failure with a few cases. Finer ones were never told apart by anybody. |

## Rules

- [API design](../../guides/api-design.md)
