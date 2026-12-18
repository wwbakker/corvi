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

Status: accepted and implemented on the settings page and the actions editor.

| Decision | Reason and boundary |
| --- | --- |
| A navigation guard asks before leaving with unsaved edits | Auto-save would write decisions the user never made, and letting the draft go already loses work. Asking does neither. |
| Three answers: Save and leave, Discard and leave, Stay | "Leave without saving" and "I did not mean to leave" are different intentions. Escape is Stay. |
| The page publishes its dirty flag, its save, its words for what is unsaved, and the view it guards; the shell owns the history and the URLs | The page alone knows its draft, the shell alone navigates. The prompt's save is the page's own save, so the button and the dialog cannot drift; what is unsaved is the page's to name. The URL a held Back puts back is the guarded view's, encoded in one place. |
| Back and Forward are guarded like clicks | Back is the likeliest accidental exit. While the prompt is open the guarded view's URL is pushed back, so the address bar and the page on screen never disagree. |
| Not window close, quit, or reload | That is the host's unload path (`beforeunload` and the host bridge), a different mechanism from in-app navigation. A follow-up change. |

The guard is the shell's generic mechanism (`packages/ui-corvi/src/app-root/navigation.ts`), and the
prompt is the shell's too (`packages/ui-corvi/src/app-root/ui/UnsavedChangesDialog.tsx`): the settings page
was its first user and the actions editor its second, each naming what it has unsaved. The rule
is unchanged; the pattern moved into the shell when the second page arrived.
