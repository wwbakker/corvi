# Changes

![A change's dashboard](../images/change.png)

A change groups work across repositories, associated tickets/pull requests, documents, and
terminals. Active changes live under `~/corvi/changes/<id>/`; finished records move to the
configured archive.

## Creating an idea

**New** opens the wizard: one screen, the plan on the left and everything else down the right.
The left half is `PLAN.md`'s starting text in the Markdown editor, seeded from the `planTemplate`
setting (see [configuration](configuration.md)). A new idea opens on that heading: the keyboard is
in the plan, with the title the first thing to type. The shipped template is a lone `# `, so the
heading is empty and takes the title you write; a template that puts a title there has that title
selected, so typing replaces it. The change's name is the plan's first `#` heading — the title
follows it as you write, one-way, and the id and branch follow the title until you edit either by
hand.

The right half holds the sections. Each enabled issue integration is collapsed to its pick: Jira
tickets and GitHub issues alike are a single field with an **Edit…** that opens the board or the
issue list in a dialog, where you can select or create an issue (the GitHub field shows the
issue's number under its repository). Picking an issue names the change too — by writing the
plan's heading — while that heading is still the template's; your own words are never rewritten.
Both issue integrations can be used together. Below them: the workspace, the change id and
branch, and the repositories as a small list of what is picked, with the same kind of edit
button over the directory browser. Repositories are optional for an idea; the browser starts at
`repositoriesDirectory` and can go up to `/` through the path above the tree. It is the file
browser of the Files tab showing directories only, and it changes nothing on disk. A repository
carries a **repo** mark (**added** once it is in the change); `Enter` or a double-click on one adds
it, and again takes it out, as its menu's **Add to the change** and **Remove from the change** do;
on a plain directory they open it.
`↑`/`↓` move, `→` and `←` open and close a directory, and the keyboard mark beside the filter lists
the rest. **Show hidden directories** lists dot-directories too. The settings' directory picker is
the same browser: the directory under the cursor (or, with none, the one the tree shows) is the
choice, and `Enter`, a double-click or `Ctrl+Enter` uses it. Above the tree, **Recent** offers the repositories this
workspace's changes used, the most recently active change first: the latest of when it was
created, started or finished (up to eight, only those still on disk). A click adds one, and so does
`Alt` with the number on its chip, from anywhere in the browser; one already selected shows a ✓.
Where the desktop takes `Alt`+number for itself, the click and `Tab` still reach the chips.

Leaving the wizard preserves one draft in the page. It appears under **Ideas** as *New idea* or
its title. Reopening restores the fields and selections. **Discard** removes it; closing/reloading
the application forgets it. No server-side change exists until **Create idea**, which
`Ctrl+Enter` also does — and `Ctrl+Enter` closes the wizard's own browsers (repositories, a
step's picker) and confirms the dashboard's **Repositories** dialog.

Creating an idea writes its record and `PLAN.md`, and opens the change on its plan. The selected
repositories get their checkouts straight away — the worktree and the change's branch exist from
creation, so an agent works in them while the change is still an idea — and a linked Jira ticket
is assigned to you. No ticket moves yet. The **Plan** tab edits the same file an agent can read.
**Brief the agent** pastes the configured briefing into the change's terminal.

The chosen workspace also decides *where* the idea is made. With a remote workspace selected, the
wizard asks that server for its plan template, issue boards and repositories, and **Create idea**
creates the change there — its terminals, its checkouts, its integrations — opening on its plan
just like a local one. See [workspaces](configuration.md#workspaces).

`Ideation` is an ordinary phase: pick `Implementation`, `Verification` or `Blocked` from the
state menu to leave it, and pick `Ideation` again to come back. The **first** departure from
`Ideation` is what starts the work: the associated ticket moves to its start status (a backlog
ticket comes onto the active sprint). The change records that moment (`startedAt`), so moving
back to `Ideation` and out again is a plain phase change — the ticket is not reassigned and an
advanced ticket is not pulled back.

The ticket move is never fatal: a slow or failing ticket system does not hold up the phase
change — the record is written before the move is attempted — but the phase change's response
does wait for it, so a slow Jira makes that one click slow. A failure is a line in the server log
rather than a message on the page — the phase change stands, and the ticket is yours to correct
from the Jira card. A change created directly in a
working phase (rather than moved out of `Ideation`) never runs the start transition, so its ticket
stays in whatever status it already had.

Checkouts are not brought up to date by a phase change. The **Local changes** card offers
**Fast-forward** on a repository row when that checkout is clean, has no commits of its own, and
is behind the same ref the checkout policy advances to — the selected branch's remote counterpart
for an existing branch, the base (or the repository's own default branch) for a new one. The
action fetches first and then fast-forwards only, so it never rewrites a branch and never runs
over uncommitted work; it advances the checkout that is there and never creates one. The card
itself refreshes its repositories in the background at most once every five minutes (one fetch
per repository per window, never waited on by the page), so a checkout that fell behind while the
change sat shows the action on the next poll rather than only after a manual fetch.

## Repositories and checkouts

Each repository's checkout answers two questions independently: where the checkout lives, and
which branch it uses.

Where it lives:

- **New worktree:** a separate checkout in the change directory. The source repository keeps its
  own checkout, and Corvi owns the worktree: completing or cancelling the change removes it.
- **In place:** the repository's own checkout, linked into the change directory for reading.
  Corvi never removes it; only the link goes.

Which branch it uses:

- **New branch:** the change's branch — created where the repository's `base` branch left off
  when it does not exist yet, attached when it does.
- **Current branch:** whatever the checkout has checked out now, untouched. Nothing is created,
  switched or fetched; the change follows the checkout, and its branch is read live wherever it
  matters. Only possible in place: a branch already checked out somewhere cannot also live in a
  worktree.
- **Existing branch:** a branch you name. It is only ever attached — a remote-only name gets a
  local branch tracking it — and never created from a base. A selection such as `origin/topic`
  attaches local `topic`, not a detached commit. In a worktree it is checked out there; in place
  the repository's checkout switches to it (a dirty checkout is left alone and reported).
  Exact local names take precedence, including names containing slashes. An ambiguous remote-only
  name or a corresponding local branch tracking a different remote is reported without changing
  the checkout or its upstream.

Two branch questions per repository, split on purpose:

- **Starts from** (`base`) — where a new branch grows out of. Offered for *New branch* only.
- **Merges into** (`target`) — what a pull request targets, and the ref the dashboard measures
  "merged" against. Offered for every row; another change's branch makes a stacked pull request.
  Unset means the base, and then the repository's default. A record written before the split has
  one field serving both, and keeps meaning both.

Freshness is checked twice. Existing branches refresh from their selected remote ref or upstream;
new branches use the chosen base. Corvi fetches the relevant remote before it creates or moves
anything — a fetch that will not answer stops that repository's checkout and is reported;
nothing is made from refs that may
be stale — and it only ever fast-forwards a branch, never resets or rebases one. Where the base
moved on and the branch has commits of its own, the checkout is left exactly as it is and the
row says why. The check runs at creation, on a repository edit, and when the **Local changes**
card's **Fast-forward** action is used — which is how a checkout picks up the base commits that
landed while the change sat.

A retry does not automatically repair a worktree that is detached or has been switched away from
its expected branch. Inspect and preserve any work first, then explicitly switch to the intended
local branch and retry. Older records naming `origin/…` remain supported without editing the record.

Repositories without a remote can still use local branches. Creating a worktree must not make
the remote default branch the new branch's push upstream.

The Local changes card's repository editor applies additions/removals together when confirmed.
Cancelling the editor changes nothing. An existing change's list may be emptied and repopulated.
Repositories with the same directory basename cannot share a change directory.

Removal safety is enforced on the server:

- Removing a worktree with uncommitted changes to tracked files refuses outright, even with
  force: that work would be lost. The refusal names the files.
- Anything else that leaves work behind — a worktree with untracked files (named in the question)
  or unpushed commits, a checkout used in
  place with uncommitted or unpushed work — asks first and goes ahead when confirmed. A checkout
  used in place is left exactly as it stands: only the link goes.
- Unpushed commits require acknowledgement; the branch remains unless its contents are proven
  integrated into the default branch. Only a branch Corvi created for a worktree is ever deleted;
  an existing branch you named is yours and stays.
- A failed integration proof keeps the branch. A cautious display label is not proof for deletion.

### What a new worktree inherits

The `worktreeCopy` setting defaults to:

```text
.idea  .bsp  .bloop  .scala-build  .metals  .vscode
```

Only directories ignored by the destination worktree are copied. Paths inside copied files are
rewritten to the destination without replacing unrelated path prefixes. Existing destination
settings are left alone. Build outputs such as `target` and `node_modules` are not copied, and a
copy failure does not make worktree creation fail.

Anything a new worktree has to build or download first — dependencies, a browser, a binary — is a
script with `onCreate: true` ([scripts and prompts](configuration.md#scripts-and-prompts)): Corvi runs it once,
in a window of its own, when a change gets new worktrees: at creation, when a repository is added,
when a checkout is retried, and on reopen. A checkout that fails does not hold back the others. A
repository carries its own in its `.corvi/` (Corvi's is `.corvi/scripts/setup.script.md`, which runs `bun run setup`).
An agent started with the change waits for it: its window opens when the scripts have ended, or after
ten minutes (`CORVI_SETUP_WAIT_MS`, in milliseconds) if one is still running. Until then **Agent starts
after setup** stands in the title row: its menu starts the agent now, or drops it. When setup failed, or is
not done by then, the agent's workflow step says so, naming the window unless you closed it.

## Dashboard and review

A change's page is its title row — name, id, branch, state and actions — over a row of its terminal
windows, its terminal, and a strip of its views down the right edge that open beside the terminal;
[the interface](interface.md#change-views) describes them.

The dashboard shows the notes above independently loaded integration status cards: local
worktrees, Jira, GitHub pull requests/checks, and Azure pipeline runs where enabled.
At every panel width it is one list — the notes first, at the top, then the status cards — that
scrolls inside the panel.

A card that owns something editable carries a pencil in its header, the same way the Local
changes card's repository editor does. The Jira and GitHub issues cards re-point their change at
another issue through it: the board or issue list again, and what the change's completion later
moves or closes follows the new link. The old ticket is left where it is. A finished change is a
record — its cards carry no pencil, and its links are read-only.

The **Plan** tab holds the change's own document, between the dashboard and the tabs extensions
contribute: `PLAN.md` as Markdown source, in the same editor the notes are written in. The text
follows the file when it changes outside Corvi — an agent or an IDE editing it — and when edits
are in flight it asks, with **Reload** and **Keep mine**, before either version goes away. A
finished change's plan is a read-only record.

The **Files** tab shows per-repository staged/unstaged changes and diffs, and browses each
checkout's files: images are shown, and text files open in an editor. Its commit, push and file
browsing are described in [integrations and included features](integrations.md#files).
Repository menus can open the relevant checkout in the file manager or IntelliJ when available.

## Workflows

A change can have a **workflow**: the steps an agent follows for it — plan, implement, review —
with the ways from one to the next, where it is in them, and what happened so far. It is the
change's own copy (`<change>/workflow.yaml`), made from a **workflow template** when the change is
created or later, so changing it never touches the template. Moving the phase by hand does not
move the workflow; a step can name the phase the change moves to when the workflow begins it (see
below).

A new change starts on the `defaultWorkflow` setting's template (none unless set; see
[configuration](configuration.md#workflow-templates-and-workflow-steps)); the wizard's
**Workflow** field picks another, or none, as does `corvi change create --workflow <template>`
(`--workflow ""` for none). A change without one picks a template on its **Workflow** tab and
opens it with the open (folder) button.

**Start an agent on the workflow** (under the wizard's **Workflow** field; `corvi change create
--start-agent`) opens an agent in the new change once it is set up, on its harness, told to follow
the workflow: its first step starts at once. The wizard remembers the choice per workspace, and
offers it only with a workflow chosen. An agent that cannot start (no workflow attached, a harness
that does not resolve) is reported with the change's other setup results; the change is made all
the same. The agent is yours, not the orchestrator's: it takes none of its slots.

Some work on a change is done by hand. **Disable** (the switch on the **Workflow** tab, or the
step button's menu; `corvi workflow off`) sets the workflow aside without losing it: it keeps the
step it is at, whether it was halted, and its history. While it is disabled, agents are told not
to follow it, finishing or continuing a step is refused, the sidebar shows no step badge and the
step button reads **○ Workflow disabled**. You can still edit it and jump it to another step.
**Enable** (`corvi workflow on`) picks it up where it was.

The **Workflow** tab draws the steps as a graph, the current one outlined: green while it is
worked on, yellow when the workflow is halted before it, waiting for you. The toolbox on the left
offers the workflow steps — click one to read it in the inspector, drag it onto the canvas to add a
copy; **New** is an empty one to fill in — and the inspector on the right edits what is selected: a step's name, id, who finishes it, its halt, the phase it puts the change in, its instructions and its outcomes, or which outcome a
connection takes. Dragging from a step's bottom handle to another step (or to **End**)
connects them, and dragging from **Start** to a step makes the workflow begin there; **Delete** (the key, the bin at the top of the inspector, or the right-click menu)
removes the selected step or connection, after asking. Ctrl-, ⌘- or Shift-click steps, or draw a box
around them with Shift held, to choose several and delete them together. A step's **outcomes** are the results it can finish with (`approved`,
`changes-requested`), and whoever finishes it picks one. An arrow takes one of them: drawing it asks
which, unless only one is left. Several can lead to the same step, or to **End**, and one arrow can
take **any outcome**. An outcome without an arrow is marked on the step, and the step cannot be
finished with it until it is connected. Renaming an outcome renames it on its arrow, and deleting it
deletes the arrow. Right-click a step to jump the workflow
there, toggle its halt, make it the start, connect it to the end, duplicate it, save it to the
workflow steps catalogue (**Save to catalogue…**, which every toolbox then offers), or delete it. The
step the workflow is at cannot be deleted. Deleting the step **Start** leads to moves **Start** to the
nearest step left after it, or to the workflow's first step when it led to none. In a workflow template,
**Start** is left without a step instead, and the template cannot be saved until you give it one. A finished step carries a ✓ and, when it
was finished more than once, how often. Under the inspector is the history: who
finished which step, which way, and the note they left. Everything stays editable while the
workflow runs; an edit made while an agent moved the workflow is refused and the tab re-reads.
Steps that came from a template inside the template are framed as a block. The frame's name selects it,
and **Open template** in the inspector goes to the template they were copied from: in the Configuration
view, or in the change's Files tab when a repository has it. It opens a template that is turned off too.
Over the top of the canvas, the tab warns about a step nothing leads to, an outcome that is not connected and an agent step with no instructions for its
agent to follow; so do the CLI's and the agent tools' edits. A workflow template says the same in
the Configuration view (on its row and in its editor) and in `setup workflow-templates list`, once
the step files it points to are read, so an empty step shows before a change copies it.

Steps that came from a template inside the template
([blocks](configuration.md#workflow-templates-and-workflow-steps)) are drawn in a frame with that
workflow's name. They are ordinary steps of this change: jump to them, halt before them and edit them
like the others. Click the frame's name to edit the instructions that apply to all of its steps. A
step dropped inside a frame joins that block. The tab's status, the history and the step button's
jumps name such a step with its block (**Feature › Plan**).

The step button in the title row, left of the phase, names the current step. Its first entry,
**Follow the workflow**, pastes a prompt into the window you are on — offered only when that window
is an agent's — telling it to read the workflow (`workflow show`) and its current step (`workflow step`), and to
go on from there; it is the `workflow` prompt, which you can edit in the Configuration view. Under it
are the quick moves: finish it by one of its ways out (with a note for the next step), continue past a halt (a
halted step is continued, not finished), halt before the next step, jump to another step, and disable the workflow. Finishing a step is
done here, not on the **Workflow** tab.
What the server refuses shows beside it.

**Agent steps** can be finished by the agent or by you; **user steps** only by you — the tab and
the step button act as you, the CLI and the agent's tools as the agent. A step with **halt before**
on stops the workflow on arrival: the status is *waiting* until you say continue (the **Continue**
button, or tell the agent, which runs `workflow proceed`). Turning a halt off releases the
workflow if it is waiting there; a jump ignores halts.

A step may name a **phase** (Ideation, Implementation, Verification or Blocked). Beginning it —
a finished step's move, a jump, continuing past its halt, or attaching the workflow to an
existing change — moves the change to that phase; arriving at a step halted before waits for the
continue, the phase with it. Editing the workflow does not, so a phase you set by hand stays until the workflow
next moves; a change created with a workflow keeps the phase you chose for it. The shipped steps
put Plan in Ideation, Implement in Implementation, and the reviews and Commit, PR, checks in
Verification.

### Questions

A workflow says where its agent's questions go: **Questions** in the inspector when nothing is
selected, `questions: corvi` or `questions: harness` at the top of the file, carried by a template
to every workflow copied from it. Absent is `harness`: the agent asks in its own terminal and
waits there, as a harness does unasked. With `corvi` the agent asks through its `inbox` tool
([agent tools](install.md#agent-tools)) and keeps working on its own recommendations while you
answer on the **Questions** page ([interface](interface.md#questions)), so a change can run from
plan to pull request without you at the terminal. Only where a step says to stop for you, such as
**Commit, PR, checks** when a CI job has still found no runner after three re-runs, does the agent
ask a question to wait for, and stop until you answer it.

The setting is read when a terminal of the change is opened, and stays as it was for that
terminal: changing it applies to the windows you open afterwards, and the **Questions** page names
the agent windows opened before it, to restart. An agent in such a window is told so when it reads
the workflow (`workflow show`, or after `workflow attach`): it has no `inbox` tool, so it asks with
`corvi inbox ask` in a shell and checks `corvi inbox read` itself. Every terminal of a change set to `corvi` carries
`CORVI_QUESTIONS=corvi`, so an agent started in it, by a harness profile or typed into a shell, is
offered the `inbox` tool. Claude Code is kept from asking in the terminal: a harness window starts
it without its own question tool (`--disallowedTools AskUserQuestion`), and in a shell Corvi's
Claude Code plugin refuses that tool and points the agent at the inbox. opencode is started without
its question tool too, through the pane's `OPENCODE_CONFIG_CONTENT` (an `opencode` typed into a shell
needs `--standalone` for that). The other harnesses keep
theirs and are told by the tool's description to ask through Corvi. A subagent's window is not
affected: its questions are its replies to the agent that delegated to it.

### Subagents

A workflow can also say where its agent delegates work: **Subagents** in the inspector when nothing
is selected, `subagents` at the top of the file, carried by a template like `questions`.

| `subagents` | Corvi's `subagent` tool | The harness's own subagents |
| ----------- | ----------------------- | --------------------------- |
| absent      | offered                 | offered                     |
| `corvi`     | offered                 | taken away                  |
| `harness`   | not offered             | offered                     |
| `none`      | not offered             | taken away                  |

Claude Code and opencode lose theirs. A harness window starts Claude Code without the tools that
start subagents (`--disallowedTools Agent,Workflow`), and in a shell Corvi's Claude Code plugin
refuses them. opencode is denied its `subagent` permission through the configuration every Corvi
terminal gives it (an `opencode` typed into a shell needs `--standalone` for that); a rule of your own
for one agent can still allow it. A skill or plugin that starts
agents does not work there either. pi and agy keep theirs and get only Corvi's side of the setting;
`workflow show` tells every agent where to delegate.
The setting decides what an agent is offered, and is not a lock: `corvi subagent` in a shell works
whatever it says.

Like `questions`, it is read when a terminal of the change is opened (`CORVI_SUBAGENTS` in its
environment) and applies to the windows you open afterwards. A subagent's own window is not affected.

A step whose instructions use Corvi's subagents, such as the shipped **Agent review**, still works. With
`harness` the agent is told, when it reads the step, to give the task to one of its harness's own
subagents. With `none` it is told to do that part itself, and the workflow has a warning that names
the step: such a review does not come from fresh eyes.

### Following a workflow

An agent reads the workflow through the `workflow` tool or `corvi workflow`: `show` once for the
overview and the workflow's own instructions, `step` for the current step's instructions (with
the note it arrived with), and `done [outcome] "<note>"` when it is finished (`--note` takes the note
too). On a step without named outcomes, `done "<text>"` takes the text as the note, unless it is another step's outcome.
`corvi change show`
says which workflow a change has. The save button saves a change's graph as a workflow template
(`corvi workflow save-as`; with `--step <id>`, one step as a workflow step, which the step then
remembers as its origin) — a step still matching the step file it came from is saved as a pointer
to that file ([configuration](configuration.md#workflow-templates-and-workflow-steps)); the bin
detaches it, removing the workflow and its history (`corvi workflow detach --force`). The save
dialog saves into the change's workspace and lists the templates (or steps) already there; pick one
to reuse its id. Saving over one that is there asks first — for a step, every
template that points to it changes. `save-as` from the CLI or an agent replaces a template without
asking, but a step file only with `--overwrite`.

Corvi ships these as built-in files (see
[configuration](configuration.md#the-configuration-view)): copy one to a workspace to edit it. The template **Feature** is Plan → Implement → Agent review, where the review — which the
agent hands to a reviewer subagent — either sends the work back (`changes-requested`) or ends it
(`approved`), with no halts. Plan writes the approach into the change's plan, with what shows each part
is done, which the review judges the work against. Implement finishes with a note of the checks it
ran, which the review passes to its reviewer so they are not all run again, and a later round goes to
the same reviewer. The shipped steps also include **Human review** (a user step),
**Commit, PR, checks** (commit on the change's branch in the repository's own style, bring it up
to date with the default branch, push, open the pull request, confirm it can be merged and that the
repository's CI started — a pull request that conflicts runs none, and a lone code scanner passing
is not the checks passing — and watch its checks until they pass; a failure clearly unrelated to
the change is re-run once and recorded as a flake; the pull request is never merged), and **New**,
an empty step to fill in.

## Names, state, and ordering

The active lifecycle states are:

```text
Ideation
Implementation
Verification
Blocked
```

Ideas are grouped separately; active work is ordered by state and then newest first. Finished
changes are listed separately as `Completed` or `Cancelled` and remain readable.

State is chosen by the user rather than derived from ticket or pull-request status. Every manual
phase — `Ideation` included — moves to every other from the state menu; `Completed` and
`Cancelled` are reached only by completing or cancelling. A record without a state is treated as
`Implementation`.

Each edit is written only onto the revision the server read for that request. If another write
lands between that read and the edit's write — the lifecycle finishing the change, a title
refresh or a background title refresh — the edit is refused with a conflict instead of
overwriting it: reload and make the edit again. Edits made one after another do not conflict; the
second reads the result of the first.

A change's title can come from its associated issue. Provider failures leave the last stored title
intact. Renaming through the change's Actions menu makes the title user-owned; clearing the edit
allows automatic naming again. Archived records retain their names.

## The change record

`change.json` holds the change's name, state, and one checkout spec per repository — where its
checkout lives, which branch it uses, and what that branch starts from and merges into (see
[Repositories and checkouts](#repositories-and-checkouts)). Once the change first leaves
`Ideation`, the record also holds `startedAt`: when its work began, which is what keeps the ticket
move to one time. The record carries the format's version in `formatVersion`.

Corvi upgrades the record in place: a record from before the format version is converted on its
next read, and one written by a newer Corvi is opened read-only — every write is refused with an
explanation, so a newer format is never flattened into an older one. Upgrade Corvi before editing
a change a newer version has written.

## Completing a change

**Complete change** evaluates readiness against fresh relevant state. A blocked operation explains
its reasons. Forceable reasons can be acknowledged individually — untracked files among them;
uncommitted changes to tracked files and an idea cannot be overridden.

Normal completion merges eligible outstanding pull requests, performs required issue/completion
steps, removes worktrees safely, closes the change's terminal, keeps the agent transcripts (see
[Transcripts](#transcripts)), and archives the record and documents.
Merges run sequentially: if one fails, later merges have not happened. A provider step failure stops
completion and is visible in the progress record.

Current GitHub behavior uses squash merging. Required reviews and requested changes block ordinary
completion; no review decision does not itself mean a required review is missing. Stack merging
uses the asynchronous provider operation and reports a queued result when it has not landed yet.
A branch proven integrated can count as merged without a pull request, unless an open pull request
still asserts it is under review.

Completing with acknowledged overrides can leave unmerged pull requests open and unpushed commits
on their branches. The overridden reasons are recorded and shown. Cancellation is a different
operation; use it when abandoning rather than completing work.

Progress is stored in `completion.json`: steps, running/done/failed status, details, and timestamps.
It remains visible after a restart or from another page. **Try again** reassesses what remains,
including merges already completed; do not assume that arbitrary external operations are exactly-once.
The progress card remains available after successful completion.

Finished changes retain their dashboard without mutation actions. The server also rejects actions
that would revive an archived checkout. Browsing a finished change does not start a terminal.

## Cancelling a change

**Cancel change** shelves each worktree's uncommitted work, removes local worktrees/links, closes
the terminal, keeps the agent transcripts, and archives the change as `Cancelled`. It does not
close pull requests or move tickets. The result lists what remains open, and which repositories'
work was shelved.

Nothing is lost by cancelling. Uncommitted changes to tracked files and untracked files go onto a
shelf (see [Files](integrations.md#files)) before the worktree is removed — an
idea's worktree is a real checkout and no exception — so they are neither refused nor asked
about. Ignored files (build output) are not kept. A checkout in the middle of a merge with
unresolved conflicts is refused: resolve them first. Unpushed commits still require
acknowledgement: they remain recoverable on the retained branch. Branch retention is reported
from the actual removal result, not assumed before checking. Checkouts used in place are left
exactly as they are, uncommitted work included.

The record remembers the state it was cancelled from (`cancelledFrom`).

## Reopening a change

A cancelled change shows **Reopen** beside its badge. Reopening moves its directory back from the
archive into its changes root, returns it to the state it was cancelled from (`Implementation`
for a change cancelled before that was recorded), makes its worktrees again through the same
checkout run creation and a repository edit use — the kept branch is attached, a deleted one is
created again from its base, and nothing is rebased — and applies the shelf cancelling made in
each repository. A shelf that does not apply cleanly keeps its conflict markers and stays in the
**Shelves** list; one whose checkout could not be made waits there too. The page says which.

A directory left behind in the changes root under the same name (see [Left behind](#left-behind))
is never overwritten: reopening refuses until it is moved away. A completed change does not
reopen; it landed.

## Transcripts

Completing or cancelling a change copies every agent session that ran in it — in the change
directory, its worktrees and its subagents' directories — into the change's `transcripts/`, so
the archive keeps them. The copies are the agents' own files, whole: pi's session files, and
opencode's sessions as `opencode session export` writes them. The agents' stores are only read,
so an agent resumes its own session as before, including after a reopen. pi's sessions are found
where pi's own configuration puts them (`PI_CODING_AGENT_SESSION_DIR`, its `sessionDir` setting,
`PI_CODING_AGENT_DIR`, else `~/.pi/agent/sessions`) and confirmed by the directory each session
records; Claude Code's are found in `projects/` under its configuration (`CLAUDE_CONFIG_DIR`, else
`~/.claude`) and, with Omarchy's agent accounts, under the configuration of the account selected
when the change is archived as well; opencode is asked through its CLI, and only when it has a
database (`OPENCODE_DB`, else its data directory). A Claude Code session that ran under an Omarchy
account which is no longer the selected one is not found. A failure to read them is noted in the progress and does not stop the archive.

A finished change has a **Transcripts** tab: the sessions listed — the change's terminal, each
subagent, each checkout — and the selected one shown as a conversation, with thinking, tool calls
and their results folded away.

## Left behind

The **Left behind** page lists directories in the changes roots that no longer contain a change
record. They may hold build output or scratch files. Nothing is deleted automatically.

Deletion refuses a directory that still has `change.json` and leaves the archived copy alone.
Repositories and registered worktrees are identified in the confirmation; removed worktrees are
pruned from Git's registration. Inspect the contents before confirming deletion.

## Other actions

**Copy PR description** collects the change/ticket description and repository pull-request links.
A repository without a pull request is still named. Terminal controls and agent briefing are
described in [terminals](terminals.md) and [configuration](configuration.md).
