---
summary: "A control says what the pointer looks like over it, where it is drawn, and Blood shows that; the window never sets the pointer itself."
from:
  - id: simplicity
    because: "With two that set the pointer, the last one wins: it flickered between them, and then stayed plain."
  - id: local-reasoning
    because: "The shape is said beside the control, and not in a list elsewhere of where the controls are."
context: >
  Since 0.0.29 Blood sets the pointer before each wait for an event, to what the control under it says with `View.cursor`, over what a program
  set itself. Rethink it when Blood leaves that to the program.
reviewed: 2027-01-01
---

## Rules

- The window as a whole says `.Pointer`, which every control in it gets that says nothing else.
- What lies over the window (`overlay: true`) does not get that: it says it again for its own controls.
- What is only read or listened to says `.Default`.
- No `set_cursor` in the window. A test in `apps/window/app/src/window/pointer_tests.blood` goes over every screen for a control without a shape.
