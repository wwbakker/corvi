---
summary: "One file says the shape of everything that crosses the server's API, its programs in Blood share one set of types for it, and tests hold them to the file."
from:
  - id: local-reasoning
    because: "What crosses a boundary is written down at the boundary, and not in what each side happens to read. The type there says all of it."
  - id: simplicity
    because: "One description cannot drift from another one, and a field is written down once for all programs in Blood."
context: >
  The window, the phone, the command line, agents and other Corvis of other versions use the API. The server, the
  window and the phone are in Blood and in one workspace, so they can share code; the tests and other languages cannot.
reviewed: 2026-12-29
---

| Decision | Reason and boundary |
| --- | --- |
| `apps/api/shapes.json` has every request and answer | Data, not code: the TypeScript tests read it, and a client in any language can be held to it. |
| The server and its clients use the same types (`apps/api`), with the names that the file has | They cannot drift apart. What the server answers is held to the file by its suite. What a client sends is held by a test, since the server takes most requests apart by hand to say what is wrong with one. |
| What the phone uses is a package of its own (`apps/api/phone`), in the same namespace | A phone is offered an update when the app's sources change, and the rest of the API is no part of them. The compiler refuses the app a type that is not there; it is then moved. |
| A word that can get a new one is text in a type that is read, and a field that came later has a default | A list with one entry from a newer Corvi would not be read at all otherwise. The server checks the words of what it takes and of its files. |
| It is checked by the tests, and not while Corvi runs | The server checks what comes in by itself, with a sentence for who sent it. |
| A client skips what it does not know | Versions differ: a phone is updated later than its computer. |
| A refusal says what is wrong, and its status is given where it is made | The server has one kind of failure with a few cases. Finer ones were never told apart by anybody. |

## Rules

- [API design](../../guides/api-design.md)
