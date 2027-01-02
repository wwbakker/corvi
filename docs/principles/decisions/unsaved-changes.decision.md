---
summary: "Leaving a page or closing the window with unsaved edits asks Save and leave, Discard and leave, or Stay; there is no auto-save."
from:
  - id: joy-and-craft
    because: "Losing work to an accidental click or Back is the kind of friction Corvi must not have."
  - id: local-reasoning
    because: "Every way out of a page is one message, so one place holds it back, and no page has to think of it."
context: >
  The settings and the configuration files are edited as drafts; Back is the likeliest accidental exit.
reviewed: 2026-12-28
---

| Decision | Reason and boundary |
| --- | --- |
| A navigation guard asks before leaving with unsaved edits | Auto-save would write decisions the user never made, and dropping the draft loses work. |
| Three answers: Save and leave, Discard and leave, Stay | "Leave without saving" and "I did not mean to leave" are different intentions. Escape is Stay. |
| Back and Forward are guarded like clicks | They leave the page just as well. |
| Closing the window, quitting and **Restart now** are guarded too | They lose the draft for good. When nothing is unsaved the window closes at once. A window that only goes [to the tray](tray-over-d-bus.decision.md) keeps the draft, and does not ask. |
| What ends the window asks about a begun idea, backlog entry and comment too: Stay, or Leave without it | They stay while you go to other pages, and only the window has them. There is no save: half an idea is not one yet, and it is made where it is written. |

The guard is `Model.is_held` in `apps/window/app/src/configuration/settings.blood`.
