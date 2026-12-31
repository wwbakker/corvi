---
summary: "The editor offers the fields of a configuration file while you type, and underlines what is wrong with them, from the same list as the form."
from:
  - id: joy-and-craft
    because: "An error is cheapest where it was just typed, and a name that is offered does not have to be looked up."
  - id: simplicity
    because: "The form, the documentation, what is offered and what is underlined are one list of fields."
context: >
  The server reads only what is saved, and says what is wrong with the field first, as `field: why` or `steps[1].step: why`, and not at which line.
reviewed: 2026-12-31
---

| Decision | Reason and boundary |
| --- | --- |
| The server decides, and the marks only tell sooner | A mark never keeps you from saving. |
| The names of other files are offered by the window, and whether a written one is right is said by the server | The window has every file that the open one sees, and the matcher of its workflow graph. A name that is half typed is not wrong yet. |
| No name is offered while a part of those files is not read | The shortest name that finds one file alone could find another one. |
| What the server said of the saved file is underlined where it stands, until the text is another one | After that it may no longer be true. The server says the place first: `steps[1].step: why`. |
| A field Corvi does not read is a remark, not an error | Other programs may keep fields of their own in these files. |
| A line under the text says it in words | An underline alone does not say why, and needs a pointer. |
| `Ctrl+.` asks for what can be written | `Ctrl+Space`, which editors use for it, is [the key of the window](keys-by-place.decision.md). |
| A workflow is only checked for YAML that does not read while you type, and is offered no fields | It has no list of them. Its graph is the editor for it. |

## Rules

- [Configuration: the editor](../../manual/configuration.md#the-configuration-files)
