# Changes

![A change's dashboard](../images/change.png)

A change groups work across repositories, associated tickets/pull requests, documents, and
terminals. Active changes live under `~/corvi/changes/<id>/`; finished records move to the
configured archive.

## Creating an idea

**New** opens the wizard: the plan on the left, and on the right two tabs, **Idea** and **Repositories**, beside which the
plan stays in view. The plan starts from the
`planTemplate` setting ([configuration](configuration.md#settings-and-levels)), with the keyboard on its
heading. The change's name is the plan's first `#` heading, and the id and branch follow it, or the issue you pick, until you
edit either by hand. Several changes can have one name: when another change has the id already, also one that is finished, or a
repository you picked has the branch, both get a number (`fix-it-2`). The column shows it behind the name while it lists both changes. An id you
typed yourself is refused when a change has it, and goes on with a branch that is there.

On **Idea**:

- **Issues.** Each enabled issue integration has an **Edit…** that opens its board or issue list, where
  you select or create an issue. Jira and GitHub issues can be used together. Picking an issue names the
  change too, while the heading is still the template's.
- **Workspace**, change id and branch. With a remote workspace selected, the idea, its checkouts and its
  terminals are made on that server.
- **Project**: the [project](interface.md#projects) the change belongs to, if any. The three in which you made
  the most changes in the last 30 days are there to click; **Other…** lists them all.

**Repositories** are optional for an idea. The list of folders starts at `repositoriesDirectory` and can go up to
`/`. A click or `Enter` on a repository adds it, and again takes it out. Above it are suggestions to tick: the chosen
project's own repositories that are on this computer, then the ones its changes used last, or the workspace's changes while those used none. **Show hidden directories** lists dot-directories too.

Leaving the wizard keeps one draft, in the column, in the project it is for; **Discard** or closing Corvi drops it. Nothing exists on the server until **Create idea** (`Ctrl+Enter`).

Creating an idea writes its record and `PLAN.md`, and opens the change on its plan. The selected
repositories get their checkouts straight away — the worktree and the change's branch exist from
creation, so an agent works in them while the change is still an idea — and a linked Jira ticket
is assigned to you. The ticket moves when the work begins. The **Plan** tab edits the same file an agent can read.

The **work begins** once for a change: when its [workflow](#workflows) comes to a step that does so, such as **Start the
ticket** in the shipped **Feature**, or when you click **Start work** on its Jira card (`corvi change start` does the same). The associated ticket
then moves to its start status, and a backlog ticket comes onto the active sprint. The change records that moment
(`startedAt`), so a workflow that comes to the step again leaves the ticket alone.

When the ticket cannot be moved, you are told why and the work has not begun, so you can try again. One that moved but did not get
into a sprint has begun: put it in a sprint in Jira. In a workflow the step has then
[failed](#steps-that-corvi-does); the shipped **Feature** goes on to **Implement** all the same.

Checkouts are not brought up to date when the work begins. The **Local changes** card offers
**Fast-forward** on a repository row when that checkout is clean, has no commits of its own, and
is behind the same ref the checkout policy advances to — the selected branch's remote counterpart
for an existing branch, the base (or the repository's own default branch) for a new one. It
fetches first and only fast-forwards, so it never rewrites a branch. The card fetches in the background
at most once every five minutes.

## Repositories and checkouts

Each repository's checkout answers two questions independently: where the checkout lives, and
which branch it uses.

Where it lives:

- **Worktree:** a separate checkout in the change directory. The source repository keeps its
  own checkout, and Corvi owns the worktree: completing or cancelling the change removes it. This is
  what a new checkout is unless you choose otherwise.
- **Clone:** a separate checkout in the change directory that is a whole repository of its own. It
  shares no branches and no stash with the source repository, and has the source's remotes, so a push and
  a pull request go where they always did. Corvi owns it: before completing or cancelling removes it, its
  branches go into the source repository. A branch the source has commits of its own on, or has checked
  out, is kept there as `corvi-kept/<branch>-<commit>`.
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

Three questions per repository about where its work comes from and goes, split on purpose:

- **Starts from** (`base`) — where a new branch grows out of. Offered for *New branch* only.
- **Merges into** (`target`) — what a pull request targets, and the ref the dashboard measures
  "merged" against. Offered for every row; another change's branch makes a stacked pull request.
  Unset means the base, and then the repository's default.
- **Lands by** (`merge`) — a *Pull request*, or a *Local merge* (`"local"`): completing the change merges the work
  into a branch of the source repository on this computer, without a pull request. Nothing is pushed: that stays yours to do.
  **Merges into** then offers the repository's own branches, and a new branch starts from the one it goes into, so that it has what was
  merged there before. A repository without a remote always lands by a local merge. You can change this, and what it merges into, while the work
  goes on: the checkout stays as it is.

Freshness is checked twice. Existing branches refresh from their selected remote ref or upstream;
new branches use the chosen base. Corvi fetches the relevant remote before it creates or moves
anything — a fetch that will not answer stops that repository's checkout and is reported;
nothing is made from refs that may
be stale — and it only ever fast-forwards a branch, never resets or rebases one. Where the base
moved on and the branch has commits of its own, the checkout is left exactly as it is and the
row says why. The check runs at creation, on a repository edit, and on **Fast-forward**.

A checkout that could not be made, or whose folder is gone, is made when the repositories of the change are saved again: with **Save** in
**Repositories…**, or with `corvi change repository add <path>`, which keeps what the change says of that repository unless you give
something else. So is a repository used in place that could not be switched to its branch, because of uncommitted work or a remote that did not answer: it
is switched then, whatever branch it is on. Once it got to its branch, it is not switched again when you put it on another one.

A retry does not automatically repair a worktree that is detached or has been switched away from
its expected branch. Inspect and preserve any work first, then explicitly switch to the intended
local branch and retry.

Repositories without a remote can still use local branches. The Local changes card's repository editor
applies additions and removals together when confirmed.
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

### What a new worktree inherits

The `worktreeCopy` setting defaults to:

```text
.idea  .bsp  .bloop  .scala-build  .metals  .vscode
```

Only directories ignored by the destination worktree are copied. Paths inside copied files are
rewritten to the destination without replacing unrelated path prefixes. Existing destination
settings are left alone. Build outputs such as `target` and `node_modules` are not copied, and a
copy failure does not make worktree creation fail.

A new clone inherits the same. Anything a new checkout has to build or download first — dependencies, a tool, a binary — is a
script with `onCreate: true` ([scripts and prompts](configuration.md#scripts-and-prompts)), which a
repository carries in its `.corvi/`.

An agent started with the change waits for it: its window opens when the scripts have ended, or after
ten minutes (`CORVI_SETUP_WAIT_MS`, in milliseconds) if one is still running. Until then the **Workflow**
view says **The agent waits for the setup to end.** There you can start the agent now, or drop it. When setup failed, or
is not done by then, the agent's workflow step says so, naming the window unless you closed it. After a failure every step
says it until the script is run again, by you from the menu or by the agent with `corvi script run`, and ends well.

## Dashboard and review

The page and its views are described in [the interface](interface.md#change-views). The dashboard shows
the notes above independently loaded status cards: local worktrees, Jira, GitHub pull requests and
checks, and Azure pipeline runs where enabled.

A card that owns something editable carries a pencil in its header. The Jira and GitHub issues cards re-point their change at
another issue through it: the board or issue list again, and what the change's completion later
moves or closes follows the new link. The old ticket is left where it is. A finished change is a
record — its cards carry no pencil, and its links are read-only.

Repository menus can open the relevant checkout in the file manager or IntelliJ when available.

## Workflows

A change can have a **workflow**: the steps an agent follows for it — plan, implement, review —
with the ways from one to the next, where it is in them, and what happened so far. It is the
change's own copy (`<change>/workflow.yaml`), made from a **workflow template** when the change is
created or later, so changing it never touches the template.

A new change starts on the `defaultWorkflow` setting's template (none unless set; see
[configuration](configuration.md#workflow-templates-and-workflow-steps)); the wizard's
**Workflow** field picks another, or none, as does `corvi change create --workflow <template>`
(`--workflow ""` for none). A change without one picks a template on its **Workflow** tab and
opens it with the open (folder) button.

**Start an agent on it** (under the wizard's **Workflow** field; `corvi change create
--start-agent`) opens an agent in the new change once it is set up, on its harness, told to follow
the workflow: its first step starts at once. The wizard remembers the choice per workspace, and
offers it only with a workflow chosen. An agent that cannot start (no workflow attached, a harness
that does not resolve) is reported with the change's other setup results; the change is made all
the same. The agent is yours, not the orchestrator's: it takes none of its slots.

Some work on a change is done by hand. **Disable** (the switch on the **Workflow** tab, or the
step button's menu; `corvi workflow off`) sets the workflow aside without losing it: it keeps the
step it is at, whether it was halted, and its history. While it is disabled, agents are told not
to follow it, finishing or continuing a step is refused, the sidebar shows the state in the place of the step, and the
step button reads **Workflow disabled**. You can still edit it and jump it to another step.
**Enable** (`corvi workflow on`) picks it up where it was.

The **Workflow** tab draws the steps as a graph, the current one outlined: green while it is worked on,
yellow when the workflow is halted before it, waiting for you. A finished step carries a ✓ and how often. The stripe at its left is the
step's colour.

- **+ Add step**, at the top right of the drawing, lists what a step can be: **New** is an empty one, and the others are the workflow steps,
  prompts and scripts there are, and what Corvi does itself. Choose one to read what is in it. The step comes beside the one that is
  selected and in its [block](configuration.md#workflow-templates-and-workflow-steps), or else under the others.
- Select a step to edit it in **Step properties**: its name, id, [action](#what-a-step-does), colour, halt, instructions and
  outcomes. With nothing selected they are the **Workflow properties**. **History** is under them: who finished which step, which
  way, and the note they left. Drag the line between the two to size them.
- **Colour** is the one of the change's label and bar in the list of changes while it is at the step. A step without one is grey.
- **Connect** by dragging from the dot under a step to another step or to **End**; dragging from
  **Start** sets where the workflow begins. **Delete** removes the selected step or connection, after
  asking. What led to a deleted step leads on to where it led, when that is one place. The step the workflow is at cannot be deleted. Ctrl-, ⌘- or Shift-click steps, or draw a box
  around them with Shift held, to delete several together.
- A step's **outcomes** are the results it can finish with (`approved`, `changes-requested`). Each arrow
  takes one of them, or **any outcome**. An outcome without an arrow is marked, and the step cannot be
  finished with it.
- **Right-click** a step to jump the workflow there, toggle its halt, make it the start, duplicate it, or
  **Save to the workflow steps…**, which **+ Add step** then offers in every change.

Everything stays editable while the workflow runs; an edit made while an agent moved the workflow is
refused and the tab re-reads. The tab warns about a step nothing leads to, an unconnected outcome and an
agent step without instructions, at the bottom left of the drawing; its zoom is at the bottom right.

Steps that came from a template inside the template
([blocks](configuration.md#workflow-templates-and-workflow-steps)) are drawn in a frame with that
workflow's name. They are ordinary steps of this change: jump to them, halt before them and edit them
like the others. Click the frame's name to edit the instructions that apply to all of its steps;
**Open template** in its properties goes to the template they were copied from, also when it is turned off. The tab's status, the history and the step button's
jumps name such a step with its block (**Feature › Plan**).

The step button in the title row names the current step. **Follow the workflow** pastes the `workflow`
[prompt](configuration.md#scripts-and-prompts) into the agent window you are on. Under it are the quick
moves: finish the step by one of its ways out (with a note for the next step), continue past a halt, halt
before the next step, jump, and disable the workflow. You finish a step here, not on the **Workflow** tab.

**Agent steps** can be finished by the agent or by you; **user steps** only by you — the tab and
the step button act as you, the CLI and the agent's tools as the agent. A step with **halt before**
on stops the workflow on arrival: the status is *waiting* until you say continue (the **Continue**
button, or tell the agent, which runs `workflow proceed`). Turning a halt off releases the
workflow if it is waiting there; a jump ignores halts.

### A step that every step can go to

Some work can come up anywhere, such as being blocked. With **Any step can go here** in its properties (`fromAny: true` in its file) a step
needs no arrow that leads to it. An agent reads at each of its own steps that it can go there, when that is for (the first paragraph of the
step's instructions), and how: `workflow jump <step> "<why>"`. You go there from the step button or the step's menu, which ask you why. Who does the step reads that.

Without an arrow out of it, finishing the step goes back to the step that was left for it, with the note you give. A halt that
held there still does, and a workflow that was finished is finished again. When the step that was left is deleted meanwhile, jump to the one to go on with. With an arrow it goes where that leads.

**Blocked**, in the shipped **Feature**, is such a step, and only you can finish it: the work waits there until you have done what it needs.

### What a step does

A step has one **Action**. Click it in the step's properties to choose another:

- **Written instructions**: what you write in the step is done by the agent, or by you.
- **Your turn**: only you can finish the step, and the agent waits for you.
- **A prompt**: the instructions are from one of your [prompts](configuration.md#scripts-and-prompts). A change gets the text, which you can edit
  there. A template points to the file, so a change in the prompt changes every template that uses it.
- **A script** or **Start the ticket**: [Corvi does it](#steps-that-corvi-does).

The prompts and scripts are those of the change's workspace, its project and its repositories (`.corvi/`), the same as in its
**Actions** menu, and each says where it is from. **+ Add step** has them too, for a step that does only that.

### Steps that Corvi does

Not every step needs an agent or you. Two [actions](#what-a-step-does) are done by Corvi itself:

- **A script**, such as the tests. It runs in a window of its own, from the change's directory. Exit code 0 is `ok`, any other is
  `failed`, and so is a window that was closed.
- **Start the ticket**: the [work begins](#creating-an-idea), which moves the change's ticket to its start status. It is `ok` too when there is no ticket,
  or when the work began before.

Corvi runs the step when the workflow comes to it, and goes on by how it ended: an arrow for `ok`, and one for `failed` when you
draw it. With a note of what went wrong, a failed check can so send the work back to the agent. Without an arrow for `failed`
the workflow waits for you: **Run it again**, or jump to another step. **Open its terminal** shows what a script printed: after a failure
its window stays until the step runs again.

- It runs once each time the workflow comes there. A restart of Corvi does not run it a second time. A workflow that is disabled
  meanwhile does not move; it goes on by how the script ended when you enable it.
- With **halt before**, it runs when you say continue.
- An agent cannot finish such a step. It waits with `workflow await`, which answers with the next step that is the agent's.
- A script of the project runs only once you [approved](interface.md#approval) it. Until then the workflow waits for
  you at its step, also when that has an arrow for `failed`.
- A circle of only such steps would never stop, so it is refused.

### Questions

A workflow says where its agent's questions go: **Questions** in the workflow properties, `questions: corvi` or `questions: harness` at the top of the file, carried by a template
to every workflow copied from it. Absent is `harness`: the agent asks in its own terminal and
waits there, as a harness does unasked. With `corvi` the agent asks through its `inbox` tool
([agent tools](install.md#agent-tools)) and keeps working on its own recommendations while you
answer in the change's **Questions** view ([interface](interface.md#questions)), so a change can run from
plan to pull request without you at the terminal. Only where a step says to stop for you, such as
**Commit, PR, checks** when a CI job has still found no runner after three re-runs, does the agent
ask a question to wait for, and stop until you answer it.

The setting is read when a terminal of the change is opened (`CORVI_QUESTIONS` in its environment), and stays as it was for that
terminal: changing it applies to the windows you open afterwards, and that view names
the agent windows opened before it, to restart. An agent in such a window is told so when it reads
the workflow (`workflow show`, or after `workflow attach`): it has no `inbox` tool, so it asks with
`corvi inbox ask` in a shell and checks `corvi inbox read` itself. Claude Code and
opencode lose their own question tool in such a terminal (an `opencode` you type into a shell needs
`--standalone` for that). The other harnesses keep theirs and are told to ask through Corvi. A subagent's window is not
affected: its questions are its replies to the agent that delegated to it.

### Subagents

A workflow can also say where its agent delegates work: **Subagents** in the workflow properties, `subagents` at the top of the file, carried by a template like `questions`.

| `subagents` | Corvi's `subagent` tool | The harness's own subagents |
| ----------- | ----------------------- | --------------------------- |
| absent      | offered                 | offered                     |
| `corvi`     | offered                 | taken away                  |
| `harness`   | not offered             | offered                     |
| `none`      | not offered             | taken away                  |

Only Claude Code and opencode can lose theirs (an `opencode` you type into a shell needs `--standalone`
for that, and an opencode permission rule of your own can still allow it); a skill or plugin that starts
agents does not work there either. pi and agy keep theirs and get only Corvi's side of the setting.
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

A workspace starts with a copy of these, yours to edit (see
[configuration](configuration.md#the-examples)). The template **Feature** is Plan → Start the ticket → Implement → Agent review, where a reviewer subagent either sends
the work back (`changes-requested`) or ends it (`approved`), with no halts. From each of them it can go to
[**Blocked**](#a-step-that-every-step-can-go-to). The shipped steps also include **Human review** (a user step) and **Commit, PR, checks**, which commits, opens the pull request
and watches its checks until they pass, and never merges it.

## Names, state, and ordering

A change is **open** until you complete or cancel it, or make it [inactive](#inactive-changes). How far the work is, its [workflow](#workflows) says: the step it is at is
beside the change everywhere. A change without a workflow is just open.

All that is not finished is in one list, ideas too, the oldest first. Finished
changes are listed separately as `Completed` or `Cancelled` and remain readable. Neither follows from the status of a ticket or a
pull request.

An edit that would overwrite another write made at the same moment is refused with a conflict: reload
and make it again.

A change's title can come from its associated issue. Provider failures leave the last stored title
intact. Renaming through the change's Actions menu makes the title user-owned; clearing the edit
allows automatic naming again. Archived records retain their names.

## A change's project

A change can belong to one [project](interface.md#projects) of its workspace. The project lists it, and the
change's title row names the project and links to it. Its agents, subagents included, are told where the
project's folder is and to read `PROJECT.md` there. The project's scripts, prompts, workflows, profiles and skills are
offered in the change, before the workspace's ([places](configuration.md#the-configuration-files)).

Choose the project in the wizard, or later with **Project…** in the **Actions** menu, which also takes the
change out. A terminal that is already open keeps
what it was told. A project that is gone leaves its changes as they are, and one that is
[closed](interface.md#open-and-close-a-project) takes them out of sight until it is opened.

## The change record

`change.json` holds the change's name, state, and one checkout spec per repository — where its
checkout lives, which branch it uses, what that branch starts from and merges into, and how (see
[Repositories and checkouts](#repositories-and-checkouts)). It also holds `startedAt`, when the work on it began, `project`, the id of its project when it has
one, and the format's version. A record
written by a newer Corvi opens read-only: upgrade Corvi before editing it.

Until January 2027 an open change had one of the states `Ideation`, `Implementation`, `Verification` and `Blocked`. Corvi took
them out of its records once. When you put an open change back from a backup of before that, take the line `state` out of its
`change.json` yourself: Corvi does not read it otherwise.

## Completing a change

**Complete change** evaluates readiness against fresh relevant state. A blocked operation explains
its reasons. Forceable reasons can be acknowledged individually — untracked files among them;
uncommitted changes to tracked files cannot be overridden.

Normal completion merges eligible outstanding pull requests, performs required issue/completion
steps, removes worktrees safely, closes the change's terminal, keeps the agent transcripts (see
[Transcripts](#transcripts)), and archives the record and documents.
Merges run sequentially: if one fails, later merges have not happened. A provider step failure stops
completion and is visible in the progress record.

A repository that lands by a *Local merge* gets one commit on its branch too. It has the message of the work's only commit, or else the
change's name with what each commit was about. Where that branch is checked out, its files follow. Uncommitted work there stays, and when it is in
the way the merge stops before anything changed: commit it or put it aside, and **Try again**. Conflicts are a reason that the change is not ready: merge the branch into the
change and resolve them there. GitHub is not asked about such a repository.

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

A finished change keeps its dashboard, read-only.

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

## Inactive changes

**Make inactive…**, in the change's **Actions**, is for a change that you go on with later. Its worktrees and its terminals go, as they do
when you cancel it: what is not committed goes onto a shelf, and the branches and the agents' transcripts are kept. Commits that were not pushed are no
reason to ask, since their branch stays, also when the change had nothing of its own on it yet.

The change is not archived. It is in the column behind "1 inactive" under its project, its title, plan and project can be edited, and its
questions can be answered. Nothing runs in it: no terminal, script or agent, and its workflow stands where it was. It is in no count, its cards
are not refreshed by themselves, and the orchestrator does not go on with it. The [feedback](interface.md#feedback) that it was made of is open again, and leads back to it.

**Activate**, on its page or on that of its feedback, puts everything back as [reopening](#reopening-a-change) does. To complete an inactive change, activate it
first; to cancel it, you need not. On the command line that is `corvi change deactivate` and `corvi change activate`, with `--start-agent` for an agent on its
workflow. `corvi change list --state Inactive` lists them.

## Trials

A **trial** is a change that does a task again to compare ways of working, and is never merged. It names its benchmark, its task and its approach.
The prompt [**Compare approaches with a benchmark**](configuration.md#scripts-and-prompts) makes them, and so can you:

```sh
corvi change create login-high --title "Login, high effort" --repositories ~/code/shop --base 1f0c2ab \
  --profile workspace:high --benchmark efforts --task login --approach "high effort"
corvi --change login-high change score 8
```

`--base` is the commit to start from, and `--profile` and `--subagent-profile` are the [harness profiles](configuration.md#harnesses-and-harness-profiles) of its agent and its subagents.
The score is from 0 to 10, and can be given until the trial ends. Cancel a trial when it is done: completing it is refused, also with force.
[Insights](interface.md#insights) then compares it with the others of its benchmark.

## Reopening a change

A cancelled change shows **Reopen** beside its badge. Reopening moves its directory back from the
archive into its changes root, opens it again at the step its workflow was at, makes its worktrees again through the same
checkout run creation and a repository edit use — the kept branch is attached, a deleted one is
created again from its base, and nothing is rebased — and applies the shelf cancelling made in
each repository. A shelf that does not apply cleanly keeps its conflict markers and stays in the
**Shelves** list; one whose checkout could not be made waits there too. The page says which.

A directory left behind in the changes root under the same name (see [Left behind](#left-behind))
is never overwritten: reopening refuses until it is moved away. A completed change does not
reopen; it landed.

## Transcripts

Completing or cancelling a change, or making it inactive, copies every agent session that ran in it — in the change
directory, its worktrees and its subagents' directories — into the change's `transcripts/`, so
they stay with it. The copies are the agents' own files, whole. The agents' stores are only read,
so an agent resumes its own session as before, including after a reopen. Sessions are found where each
agent's own configuration puts them. A Claude Code session that ran under an Omarchy agent account which
is no longer the selected one is not found. A failure to read them is noted in the progress and does not stop the archive.

A finished or inactive change has a **Transcripts** tab: the sessions listed — the change's terminal, each
subagent, each checkout — and the selected one shown as a conversation, with thinking, tool calls
and their results folded away.

## Earlier versions of plans and answers

Corvi keeps the history of what is written in a workspace, so that an overwritten plan can be read back. It is a git
repository in `~/.local/share/corvi/workspaces/<workspace-id>/history/`, on the computer that hosts the workspace:

- `changes/<change-id>/` has the record, `PLAN.md`, `questions.json`, `workflow.yaml` and your notes, in the same place when the
  change is finished.
- `feedback/` has the entries, without their pictures.

Once a minute Corvi copies what is different there, and commits it. What is overwritten within that minute is not kept. Nor are
transcripts, the messages of subagents, and checkouts: those have a git of their own.

To find an earlier version, read it, and put it back in the change:

```sh
cd ~/.local/share/corvi/workspaces/<workspace-id>/history
git log -p -- changes/<change-id>/PLAN.md
git show <commit>:changes/<change-id>/PLAN.md
git show <commit>:changes/<change-id>/PLAN.md > ~/corvi/changes/<change-id>/PLAN.md
```

Edit nothing in that folder: Corvi puts its copies back, and commits anything else it finds there. While you have an older
commit checked out, it waits, and says so in [Events](interface.md#events). Nothing is ever taken out of the folder, so a
feedback entry you deleted is still there, and so is a password that was in a plan once. A change stays in the history of its
workspace when you remove that, or give it another id. Its history then goes on in the same folder, and is pushed nowhere. The
same holds for the changes from before you added your first workspace: they stay in the history of `default`.

**A backup.** Set **Backup of plans, answers and feedback** under **Settings → Locations** on the page of the workspace
(`historyRemote`) to the address of an empty repository. Corvi pushes every commit there, and takes nothing in.

- Use a private repository: all of the history goes out, also what you deleted since.
- Each workspace needs a repository of its own. One with commits of something else is refused, and left as it is.
- Git cannot ask you for a password: use an SSH key, or a credential helper that has the login.
- When it fails, [Events](interface.md#events) says so with git's words, and Corvi tells you, the same failure once a day at
  most. It goes on committing, and tries again every five minutes.

On a new computer, make the workspace with the same id, and quit Corvi. Clone that repository to the `history` folder of the
workspace; when there is one already, move it away first. Then copy the folders in its `changes/` to `~/corvi/changes-archive/`
(those you still work on to `~/corvi/changes/`), and its `feedback/` to the folder beside `history`. A change comes back without
its checkouts.

## Left behind

The **Leftovers** page lists, with their size:

- directories in the changes roots that no longer contain a change record. They may hold build output or scratch files;
- directories of 50 MB or more in the folder of a finished change that are no part of its record, as
  `<change>/<directory>`. Part of it are `transcripts`, `subagents`, `shelves`, `extensions`, `feedback-images` and what
  begins with a dot.

The second kind is mostly a checkout that could not be removed as a whole, because a program still wrote in it or its files
could not be deleted. Git forgets such a worktree and leaves the files. Completing or cancelling archives them with the
change, and says so in its result and at the step **archive the change** on the dashboard.

Nothing is deleted automatically. A clone gives its branches to its source repository first, and a
commit that is on no branch gets one there, `corvi-kept/…`. A clone that git cannot read is not
deleted: look at it yourself.

Deletion refuses a directory in a changes root that still has `change.json`, and deleting one in a
finished change leaves the change itself in the archive.
Repositories and registered worktrees are identified in the confirmation, also those deeper in the directory; removed worktrees are
pruned from Git's registration. Inspect the contents before confirming deletion.

## Other actions

**Copy PR description** collects the change/ticket description and repository pull-request links.
A repository without a pull request is still named. Terminal controls and agent briefing are
described in [terminals](terminals.md) and [configuration](configuration.md).
