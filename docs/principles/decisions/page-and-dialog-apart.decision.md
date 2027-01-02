---
summary: "A page and the dialog over it each keep what they are busy with, and what draws or changes it is told which of the two it is for. What a dialog keeps is made when it opens and gone when it closes."
from:
  - id: local-reasoning
    because: "A function that looks up which dialog is open answers for the dialog, also when it draws the page behind it, and its signature does not say so."
  - id: joy-and-craft
    because: "What you had found, typed and picked on a page is still there after a dialog over it."
context: >
  A page stays in sight behind a dialog, and both can pick repositories: the dialog of a new backlog entry opens over a new idea. They shared one browser of the
  disk, one list of what was picked and one field, so what you did in the dialog changed the page. Later each dialog had fields of its
  own in the window's `Model`, that each place which opened one had to empty: one that forgot it showed what the last dialog had left.
reviewed: 2027-01-02
---

It is `Layer` in `apps/window/app/src/window/model.blood`. Only what the pointer and the keys do asks for `Model.top_layer`.

The dialog's part is `OpenDialog` in `apps/window/app/src/window/over.blood`. Only `open_dialog` and `close_dialog` change which one is
open, and each puts a whole new `OpenDialog` in place, so nobody has to empty anything. Fill in what a dialog begins with after
`open_dialog`. An answer that is for a dialog has its `turn`, and is not taken by a later one: what was refused is then told in a notice.

Two texts are an exception, since what you wrote stays when their dialog closes: a new backlog entry, which is kept with the page's state
in `Triage`, and the title of a new project, which is `Field.ProjectTitle`.

Give a new dialog its state in `OpenDialog`, as a structure that does not know `Model`, like `ScheduleForm` or `ProjectForm`. What is
only one text is a field of `OpenDialog` itself.

What goes on after its dialog is not the dialog's: files that are being deleted are a `Removal` of their own, made when you say yes. They were one
list with what the dialog asked about, so a second question while the first were still going had a file deleted that nobody said yes to.

Two dialogs keep their state elsewhere. That of the workflow editor is in `Bench`, a package of its own, which takes an answer only for what it
draws. That of a file which others name is `Moving`, which goes on once you have answered, and whose dialog opens by itself halfway.

The form of a new idea is a page, which you can leave and come back to, so its `IdeaForm` is in `Model`. It goes the same way: an idea that is
made or discarded gets a whole new one in its place, with a `turn` of its own.

This does not go against [one of a kind](window-knows-what-it-has-one-of.decision.md): what both layers want from the server is kept
by what was asked, as the repositories that were used lately are.
