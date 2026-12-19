---
summary: "Leaving a page with unsaved edits asks Save and leave, Discard and leave, or Stay; there is no auto-save."
from:
  - id: joy-and-craft
    because: "Losing work to an accidental click or Back is the kind of friction Corvi must not have."
  - id: local-reasoning
    because: "The page owns its draft and the shell owns navigation; the guard is the shell's one mechanism every page publishes to."
context: >
  Corvi's editors (settings, configuration files) hold drafts in the page; Back is the likeliest
  accidental exit. Window close and reload are the host's unload path, a separate mechanism.
reviewed: 2026-12-18
---

| Decision | Reason and boundary |
| --- | --- |
| A navigation guard asks before leaving with unsaved edits | Auto-save would write decisions the user never made, and dropping the draft loses work. |
| Three answers: Save and leave, Discard and leave, Stay | "Leave without saving" and "I did not mean to leave" are different intentions. Escape is Stay. |
| The page publishes its dirty flag, its save and its words for what is unsaved; the shell owns the history and the URLs | The page alone knows its draft, the shell alone navigates. The prompt's save is the page's own, so the two cannot drift. |
| Back and Forward are guarded like clicks | Back is the likeliest accidental exit. While the prompt is open the guarded view's URL is put back, so the address bar and the page never disagree. |
| Not window close, quit, or reload | That is the host's unload path, a different mechanism from in-app navigation. |

The guard is `packages/ui-corvi/src/app-root/navigation.ts`; its prompt is
`packages/ui-corvi/src/app-root/ui/UnsavedChangesDialog.tsx`.
