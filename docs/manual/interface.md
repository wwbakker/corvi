# The interface

![The changes list](../images/home.png)

## Navigation

The left column lists the selected workspace's pages, your ideas and your active changes. The
workspace switcher sits beside the **Workspace** heading. Each change shows its state as a coloured
bar, an activity icon (a robot when it has an agent window, green while one is working; click it to
open that window), its builds (▶) and its [workflow](changes.md#workflows) step, marked when the
workflow is halted waiting for you. A waiting agent shows as a dot on its change and on its terminal
tab. **Questions** counts the [questions](#questions) you have not answered, and **Events** lists
[what happened](#events). **Leftovers**, the directories finished or abandoned changes left in the
changes root, is listed only while there are any; `/leftovers` opens it either way. **Projects** lists
[what the workspace keeps](#projects) besides its changes.

The bottom row holds Settings, **New feedback** ([Feedback](#feedback)), the power control
([Power down when done](terminals.md#power-down-when-done)), the update icon
([updates](install.md#updates)), and, when the running terminal host is not the one this server would
have started, a restart icon ([terminals](terminals.md#sessions-and-attachment)). Drag the column's
edge to resize it. On a narrow window it is a drawer with a toggle.

An unfinished wizard appears under **Ideas** as **New idea** or the title you typed; opening it
restores its draft.

Selecting a change opens its **Plan**. Its views (**Plan**, **Workflow**, **Dashboard**, **Files**)
open beside its terminal, and clicking a view's button again hides it. Each view has a URL, so deep
links, reload, and browser Back work. Coming back to a change lands on the view you last had open
there, until the app restarts. Leaving a page with unsaved edits asks first
([saving settings](configuration.md#saving-settings)).

Arriving at a change or a dashboard never starts a terminal: only **+**, its leader key, or work you
started does. A window you open becomes the current one; one opened by background work (a script run,
a subagent) leaves the terminal you are looking at selected.

A remote workspace that cannot be reached stays selectable, marked **(Unavailable)**, and shows its
last known data ([unavailable workspaces](configuration.md#remote-workspaces-that-are-unavailable)).

## Keyboard

Press `Ctrl+Space` and every control you can reach grows a keycap: the column's entries along
`Q W E R T Y U I O P`, the current view's controls along `A S D F G H J K L`, and the column's bottom
row on `Z X C V B`. Press one and it does what the control does. The keys follow where controls are,
so a control that is not there takes no key.

- `E` picks from **Ideas** and `R` from **Changes**. A group with several items is numbered `1`–`9` and
  `0`; the arrows and `Enter` work too. Picking a change leaves the keys up, so the next key is the
  view or terminal you were on your way to. Opening a terminal or a menu item ends the mode.
- On a change's page:

  | Key | What it does |
  | --- | --- |
  | `A`, then a number | A view: `1` **Plan**, `2` **Workflow**, `3` **Dashboard**, `4` **Files**, then any others |
  | `S` | **+**, a new terminal or web page |
  | `D` | **Select terminal**: the change's windows and browser tabs, by number, arrows or `Enter` |
  | `F`, `G`, `H` | The workflow step, the state, and the **Actions** menu |
  | `J` | **Maximize** or **Restore** the open view |

- On a project's page, `A` picks a view, `S` and `D` are the change page's, and `G` is **Maximize**. `H`
  onwards are the open view's own buttons; in its **Files** view, `K` and `L` are as below.
- In a change's **Files** view, `N` numbers the **Git** and **Files** tabs, `M` is **Go to file…** and `L` hides
  or shows the list. With **Files** open, `K` numbers the browser's controls. `L` also hides or shows the
  file tree on the **Configuration** page.
- `[` and `]` are Back and Forward. `Escape` puts away one layer at a time; `Ctrl+Space` leaves the
  mode outright. The mode does not open while a dialog is open: a dialog has its own keys.

The terminal's own shortcuts are on its cheat sheet, in the **Actions** menu, and in
[terminals](terminals.md#keyboard-and-clipboard).

`Ctrl+Space` never reaches a shell or, in the desktop app, a browser tab's page. If the mode never
opens, an input method holds the key: on macOS **Select the previous input source** (System Settings →
Keyboard → Keyboard Shortcuts → Input Sources), on Linux commonly fcitx5 or IBus. Rebind it there.

## Settings

The settings page edits the config file; [configuration](configuration.md) documents the keys and
the scopes. Its sections sit in a tree you can filter by name, and the **Global** and workspace tabs
choose the scope you edit. Some sections differ from the rest:

- **Appearance** belongs to this device, not to the config file, and applies at once, with no **Save**:
  [themes](#themes), [font](#monospace-font) and [text size](#text-size).
- **Extensions** has the on/off switches for the scope, and a section for each extension that declares
  settings.
- **Remote access** turns on the external listener and publishes it with Tailscale; **Devices** creates
  pairing codes, lists paired devices and revokes them. See [remote access](install.md#remote-access).
- **Workspace → Contexts** adds, renames and removes workspaces. Ticking **Hosted on another server**
  drops that workspace's local settings and shows its **Remote address**, **Remote workspace** and
  **Device token**, and a **Pair** control that fills the token. Changing the address or the remote
  workspace drops the stored token on **Save**, so the new target has to be paired again. See
  [workspaces](configuration.md#workspaces).

A remote workspace's own settings live on the server that hosts it.

## Themes

![The themes in Settings → Appearance & Behavior → Appearance](../images/themes.png)

Corvi ships five dark themes, chosen in **Settings → Appearance & Behavior → Appearance**:

- **Dusk** (the default): the dusk sky behind frosted panels.
- **Ultramarine**: a solid ultramarine frame, a deep-navy page and translucent blue cards.
- **Raven Black**: pure black, with colour as solid blocks.
- **Spaces**: every change lights the page with its own colour pair, derived from its id.
- **Classic**: graphite surfaces and one blue accent, with no sky, glass or glow.

The choice is kept in a browser cookie, so it applies to this browser on this machine. Another tab
that is already open keeps its theme until it is reloaded. Dusk's sky moves slightly with the pointer;
your system's reduced-motion setting stops it.

## Monospace font

Terminals, the plan editor, diffs and identifiers share one monospace font. By default it is the
system's (SF Mono or Menlo on macOS). **Settings → Appearance & Behavior → Appearance → Monospace
font** puts an installed font in front of it: type the family name as the system lists it — Font
Book on macOS, `fc-list : family` on Linux; the info icon beside the field says the same. A name
that is not installed falls back to the default. Like the theme, the choice is kept in a cookie for
this device and applies at once; a terminal picks it up when it is next shown.

Programs in a terminal often print [Nerd Fonts](https://www.nerdfonts.com) icons — pi's footer,
prompts, file listings. Corvi serves a symbols font for them, whatever font is
chosen. It is fetched by `bun install`; when that failed (no network) the icons show as boxes and the
Appearance section says so. `bun run fonts` then `bun run build:web` fixes it.

## Text size

**Settings → Appearance & Behavior → Appearance** has two sizes, kept for this device like the theme
and applied at once:

- **Terminal text size**: the text in every terminal, from 8 to 32 pixels (13 by default). In a
  terminal, Cmd/Ctrl `+`, `-` and `0` make it larger, smaller and the default again, and so do
  **Larger text**, **Smaller text** and **Reset text size** in its right-click menu.
- **Interface size**: the whole app window, terminals and browser tabs included, from 80% to 200%.
  Outside a terminal the same keys change it, in a browser tab too. A large size in a small window gives the narrow layout, with the
  navigation column as a drawer. In a browser the setting is not there: use the browser's own zoom.

## Change views

A change's page has its name, id and branch in a title row, with its workflow step, its state and the
**Actions** menu. Below it are its tabs: **+**, then its terminal windows and
[browser tabs](#browser-tabs), in an order you set by dragging. In the desktop app you drag the window
by the title row.

The views open in a panel beside the terminal, one at a time. Drag the edge between them to resize it.
**Files** takes the whole page, as does every view when the window is too narrow for both; the shells
keep running. **Maximize** gives the open view the whole page, and the views you open next too, until you
**Restore** or hide one. A change
with no window and no browser tab always shows a view.

- **Plan** is `PLAN.md`. **Edit** shows its Markdown source: Tab indents; Escape, then Tab, moves focus on
  instead. **View** shows it [as it reads](#reading-markdown). The text follows the file when an agent or
  an IDE edits it, and when you have edits in flight it asks before either version goes away.
- **Workflow** is described in [workflows](changes.md#workflows).
- **Dashboard** is the notes and the status cards. Cards load independently, so one slow integration
  does not block the rest; a card can show cached data while it refreshes. Its **Subagents** card lists
  the change's [subagents](subagents.md), with **Open** for a closed one, **Close** for a live one and
  **Continue** for an interrupted turn.
- **Files** is described in [integrations](integrations.md#files).
- A finished change also has its **Transcripts** ([transcripts](changes.md#transcripts)).

The **Actions** menu holds **Rename change**, **Harnesses…** (the change's harness profiles for shell
panes and subagents), the change's endings, its [scripts and prompts](configuration.md#scripts-and-prompts),
and the terminal cheat sheet. A script or prompt that does not fit the window you are on is disabled,
saying why. A finished change shows how it ended and, when cancelled, **Reopen**.

A change's state is yours to choose; Corvi does not infer it from pipelines, reviews or agents.

## Reading Markdown

A Markdown document you open has two modes, **Edit** and **View**: the plan, a `.md` file in **Files**, and
one on the **Configuration** page, where a file with an editor of its own has **View** beside **Form** and
**Text**. `Ctrl+E` (`Cmd+E` on macOS) in the document switches between its source and **View**. They show the
same draft at the same place, and the next document opens in the mode you chose last; files with an editor
of their own remember theirs apart from the rest. Scripts have no **View**: what they
hold is code.

In **View**, web links open where your link setting says, and a link to a heading scrolls to it. In
**Files** and on the **Configuration** page, a link to another file of the same checkout or workspace opens
it. Images are shown as links, and a document's own HTML as text, so reading a document never loads or runs
anything it names.

## Browser tabs

A change can keep web pages beside its terminals: its dev server, the pull request, a dashboard.
Each is a **browser tab** in the tab row, among the windows, with a globe in place of the state
mark. Picking one shows the page where the terminal was; picking a window gives the terminal back.

**+** opens one: choose **Web page** (`3` with the keys showing) and type the address. A bare host is
completed — `localhost:3000` opens `http://localhost:3000`, `example.com` opens
`https://example.com` — and only `http` and `https` pages open. An agent opens one with its
`browser` tool or `corvi browser open <url>` ([agent tools](install.md#agent-tools)); that tab lands
at the row's end and leaves what you are looking at alone. A tab's right-click menu renames it (empty
goes back to the page's own title) or closes it.

Windows and browser tabs share one order: drag either kind past the other. A browser tab stays beside
the window before it as windows open and move; when that window closes, the tab moves to the row's
end.

The tabs belong to the change, kept in its directory (`browser-tabs.json`): every device that opens
the change sees the same ones, a restart keeps them, and they follow the page as you navigate — the
address and title it was last at. A tab you have looked at stays loaded while you switch away; one you have not
opened loads nothing until you, or an agent's read (below), open it.

In the desktop app a tab is a browser of its own: any site loads, and sign-ins persist, in a
profile shared by every change's tabs and kept apart from Corvi itself — and from your own browser,
whose sign-ins it cannot see: sign in once in a tab and it stays signed in. It introduces itself to
sites as Chrome, so sign-in pages that turn away embedded browsers let it in. A passkey on your
phone is not offered, because the QR code for it is part of Chrome itself: choose the site's other way
to sign in (for a Microsoft account, **Sign in another way**). The page gets no permission
(camera, location, notifications), and a link that opens a new window opens in your system's
browser. In a browser, a tab is a frame inside Corvi's page: a site that refuses to be framed —
many do — shows an error there, and **open in your browser** is the way to it; back and forward
are not offered, and only what you type in the address is kept: a frame's own navigation cannot be
seen from Corvi's page. Corvi's own pages are not framed.

The keyboard goes to the page while you work in it. In the desktop app `Ctrl+Space` still opens
[leader mode](#keyboard) there, and the interface-size keys still work: the keys that follow are
Corvi's, and leaving the mode gives the page its keyboard back. In a browser they wait until you
click outside the frame. A tab in a remote workspace's change opens on the machine you are on:
`localhost` there is yours, not the remote's.

An agent can read a tab back, to check what its dev server shows: `corvi browser screenshot <id>`
saves a picture of the page in the change's directory (`browser-captures/`, the newest 20 kept) and
prints its path, and `corvi browser text <id>` prints the page's address, title and text. The
desktop app reads the page, so it works while a window of the app has the change open — a tab
never opened there is loaded out of sight for it — and not from a browser. Only a page on the
machine's own loopback (`localhost`, `*.localhost`, `127.0.0.1`, `[::1]`) or on a private network
address (`10.x`, `172.16–31.x`, `192.168.x`, IPv6 `fc00::/7`, written as the address, not a name) is
read, and only when every frame in it is too, and it stayed where it was while it was read: a site
on the internet you are signed in to in the tabs' profile never is, and the agent is told why. A
private address can also be a router's or a NAS's admin page; a tab showing one can be read.

## Projects

A change ends. A **project** is the place for what does not: notes, research, a plan for several
changes, an agent that keeps working on one subject. It belongs to a workspace, and has a folder of its
own, a list of repositories it is about, terminals, and changes.

**Projects** (`/projects`) lists the workspace's projects, with where agents work or wait in them and how
many of their changes are open. **New project** asks for a title and, if you like, repositories. A
project's page is laid out as a change's: its terminals, and beside them one of its views.

- **Overview**: `PROJECT.md`, to read and edit, with the project's repositories, its last commit and its
  changes. **New change** opens the wizard with the project and its repositories filled in; a draft you had
  begun keeps what it has, and gets only what it lacks.
- **Files**: the project's folder, with the file you pick beside it.
- **Schedules**: what Corvi starts by itself in this project ([schedules](#schedules)).
- **Orchestrator**: the pickup of this project's marked feedback, which its agent turns into changes
  ([automated pickup](#automated-pickup-and-the-orchestrator)).

The terminals open in the project's folder, and take shells and agents as a change's do. Browser tabs,
scripts, prompts and subagents are a change's.

The folder is `~/corvi/projects/<workspace-id>/<project-id>/`, plain files you can open with anything.
`PROJECT.md` is the whole record: its frontmatter holds `title`, `repositories` and `archived`, and its
text says what the project is about. The project's agents read it first, and so do those of its changes.
Editing the title there renames the project; the folder keeps its name.

Corvi keeps the folder's history by itself, in a git repository of its own: it commits what changed once
the files have been left alone for a minute, or after ten minutes when they never are. It never pushes, so
the history stays on this computer.

- The history keeps what was in a file after you delete it, a password you pasted too.
- A repository you clone into the folder would be recorded as a link, not as its files: add it to the
  project's `.gitignore`.
- A new file over 50 MB is not committed, nor is anything else until you move it away or ignore it. The
  Overview says so.

**Archive** puts a project away: its files stay to be read, no terminal opens in it, and its changes are
left as they are. Close its terminals first. **Take out of the archive** brings
it back. To delete a project, delete its folder.

`corvi project <list|show|create>` does the same from a shell, and agents have it as a tool
([agent tools](install.md#agent-tools)).

### Schedules

A **schedule** gives an agent of the project work at set times, such as updating the dependencies every
Monday at nine. **New schedule** on the project's **Schedules** view asks when, what the agent is asked, and
which agent.
The view shows when each schedule runs next and how its last run went, turns one off and on, and starts one
with **Run now**, which leaves its own times as they are.

| Agent | What a run does |
| --- | --- |
| **A new agent each time** (the default) | Opens a terminal of the project on the workspace's default user harness profile. It knows nothing of earlier runs, and is closed as the next run starts |
| **The project's standing agent** | Types the text into the one agent that also [picks up feedback](#automated-pickup-and-the-orchestrator), and starts it when it is not running. It remembers earlier runs. While it is busy or waits for you, the run waits |

Either way it happens behind what is on screen, in the project's folder. For work on a repository's code the
agent makes a change in the project with an agent of its own, on the workspace's `defaultWorkflow` unless the
text names another. The view links to the agent and to the changes it made. A change the standing agent makes
counts for a run until it is done with that run's text.

- A run is skipped until the one before it is finished: its agent has stopped, and the changes it made are
  completed or cancelled. An agent that waits for your input is not finished. For the standing agent only
  the changes count.
- Schedules run while Corvi does. When a time passed while Corvi was closed or the computer slept, one run
  starts once it is back, however many times passed. Corvi does not wake the computer.
- A schedule that is new, gets other times, or is turned on counts from then. In an archived project none
  runs.
- A run starts on time, also when `orchestratorMaxActive` changes are working. With `waitForSlot` it waits
  until fewer are. The changes it makes count as any other.
- A run that cannot start is not tried again. You get a notification, and the view says why.

A schedule is a file in the project's folder itself, not in a folder in it: `<name>.schedule.md`. Delete the
file to delete the schedule.

```markdown
---
title: Update dependencies
cron: 0 9 * * 1
---
Update every dependency to its latest version. Read the release notes of the major versions first.
```

| Field | Meaning |
| --- | --- |
| `title` | What it is called. Required |
| `cron` | When: minute, hour, day of the month, month and day of the week. Required. Quote one that starts with `*` |
| `timezone` | The time zone of `cron`, such as `Europe/Amsterdam`. The computer's own when left out |
| `waitForSlot` | `true` waits while `orchestratorMaxActive` changes are working |
| `agent` | `standing` for the project's standing agent, `new` or left out for a new one each time |
| `enabled` | `false` turns it off |

`corvi project schedule <list|create|run>` does the same from a shell, and a change's or a project's agent has
it in its `project` tool.

## Feedback

In the workspace section sits **Feedback** (`/feedback`), a built-in page always present for every
workspace. It records issues, improvements and ideas — whether the fix belongs in
a repository, a tool, the process, a harness or Corvi itself — so they can be triaged later.

Write an entry with the feedback icon in the column's bottom row, or with **New** on the page. Only a short description is required; kind (defaulting to `idea` for people and
`issue` for agents), Markdown details/examples, comma-separated tags, an optional change, the
repositories and screenshots (via paste, drag-and-drop or file picker) are optional. Opened from the
sidebar while a change is on screen, the dialog starts with that change picked. **Add** (or
`Ctrl+Enter`) saves the entry; **Cancel** (or `Escape`) discards it.

An entry's repositories are the checkouts a change made from it gets. **Recent** adds one used lately,
as a new worktree on the new change's own branch; **Edit…** opens the same repository editor as the
new-change wizard, with every other choice.
Picking a change fills them in from its repositories — each as a new worktree on the new change's
own branch, keeping what it starts from and merges into — until you edit them yourself.

The page's list shows the selected workspace's entries newest first, filtered to `open` by default,
with a search box (text anywhere in the id, description, details, tags or comments, case ignored),
filters for status (`open`, `done`, `dismissed`, `all`), kind, tag and source (`agent` or `user`),
and a checkbox that keeps only the entries marked for automated pickup.

Selecting a row opens its detail panel, where every field — including auto-filled metadata
(machine, change, harness, agent, session), the repositories and attached images — can be edited.
**Save changes** writes only the fields you edited, and is off while there are none. What an agent
or another window changes meanwhile shows in the open panel, except in a field you are editing:
then the panel names the field, and you either save your version over the other one or take the
other one with **Discard my edit**.

Below the details sit the entry's **Comments**: people write theirs there (**Comment**, or
`Ctrl+Enter`), agents with `corvi feedback comment`, which names the agent; `×` deletes one.
`corvi feedback set-status <id> <status> --note "…"` changes the status and keeps the reason as a
comment that says which status it came with (**marked dismissed**). A converted entry's comments are
part of its change's `PLAN.md`.

**Merge into this…** merges other entries that report the same thing into the one open: pick them
in the dialog (it lists the open entries; a search reaches the rest). The entry merged into keeps its
description, kind and status, and takes in each other entry's description and details (as a
"Merged from" section), its tags, the repositories it lacks, copies of its images and its comments;
when it is not marked for automated pickup itself, it takes the first mark among them. The entries
merged in become `done`, say **Merged into** with a link to it, and lose their pickup mark; their
own files stay. An entry that is already a change, or already merged, takes no part in a merge.
`corvi feedback merge <target> <source…>` does the same.

**Convert to change** creates a new change in **Ideation** with the entry's title, a `PLAN.md`
containing the description, details, context and image links, the images copied into the change's
directory and the entry's repositories carried over as its checkouts, exactly as specified; the
entry is marked `done`, links to the new change, and the new change opens. The change starts on a
workflow as one made in the wizard does: the template the entry was marked for pickup with, else
the workspace's default workflow, else none; a template that cannot be attached does not stop the
convert (`corvi feedback convert` says why the change has no workflow). With **Start agent**
ticked beside it (the button then reads **Convert and start agent**; `corvi feedback convert
--start-agent`), an agent is also opened in the new change on that workflow, as the wizard's
[option](changes.md#workflows) does; the choice is remembered per workspace. When the agent cannot start, the
entry stays open on the page with the reason, and its button opens the change. **Delete** removes the entry and its images permanently (use `dismissed`
to keep an entry out of the default view).

### Automated pickup and the orchestrator

An entry that is clear enough to be worked without you can be marked **Automated pickup** in its
detail panel. The mark names the workflow template the entry's change will follow — it is required
— and needs at least one repository, because the change's agent works in its checkout; **Save
changes** applies it, and the workflow saved is remembered for the workspace: marking the next
entry proposes it. Marked entries carry a `pickup` tag in the list. **Convert to change** on a
marked entry is you taking it yourself: the mark goes, and the change is not the orchestrator's. Once
the orchestrator has turned an entry into a change, its mark is fixed.

Marked entries are picked up in a [project](#projects), by its **standing agent**: an ordinary terminal of
the project, named "Project agent", of which there is one. You start that on the project's **Orchestrator**
view. It takes only the entries whose repositories are all in the project's list. An entry that no project covers is
picked up by nobody, and is tagged **no project** in the list: **Add to a project…** on the entry puts its
repositories in a project, or in a new one. One
that two projects cover goes to whichever starts it first.

**Start** opens it on the instructions to pick up feedback, on the harness profile the workspace names for it
(the default user profile unless one is chosen). When it already runs, **Pick up again** types them
into it, after clearing the session for instance. Close its terminal to stop it: the changes it started keep
running. It reads the project's queue, oldest
first, and for each entry it starts: the entry becomes a change of the project (as **Convert to change**
makes it), the change gets the entry's workflow, and an agent is started in it on the "Follow the
workflow" prompt, with the change's own harness profile. Before it starts anything, it
merges the queued entries that report the same thing into one (and open entries that duplicate a queued
one into that one), so each becomes one change. It decides the order, holds back entries that would edit
the same code (saying why in a comment on the entry), and runs a large refactor alone. What a later
session must know, it writes in the project's folder.

At most `orchestratorMaxActive` changes (3 unless set) have an agent working at once, counting a change
whose agent you started yourself; with `orchestratorMaxOpen`, at most that many are open. The
workspace's projects share these. The server refuses a start beyond either. A change whose agent waits
(for an answer, a permission, at a workflow halt, or with its work finished) holds no working slot, so
the next entry can start, after a cooldown (`orchestratorCooldownSeconds`, 60 unless set) that gives you
time to answer. For a minute after the server starts, an agent it has not heard from yet counts as
working. The view shows these counts and the changes the orchestrator started. The Feedback page's second
tab, **Orchestrator**, has one line per project with how its agent stands, and edits the caps, the
cooldown and the harness profile for this workspace
([settings](configuration.md#workflow-templates-and-workflow-steps)).

It does not reach into a running change: a change that waits is yours to answer. When it needs your input
itself, it notifies you as any agent does; that a turn of it is done does not, a scheduled one neither. It
is not counted by [Power down when done](terminals.md#power-down-when-done); the agents it
started are.

Every agent in the project's terminals has the same tools, so any of them, a [scheduled](#schedules) one too,
picks up marked feedback when you ask it to, and the standing agent does other work you ask for. The
`orchestrator` operations (`queue`, `status`, `start`, `await`) are on the command line as
`corvi orchestrator …` ([install](install.md)). Like `subagent await`, `orchestrator await` keeps
asking through a server that is out of reach for a moment; only one still out of reach after five
minutes ends it, with exit 3 and the call that awaits again.

Entries are stored on the machine that hosts the workspace, one JSON file per entry with its images
in a sibling directory: `~/.local/share/corvi/workspaces/<workspace-id>/feedback/<id>.json` (and
`<id>/`). A remote workspace's feedback lives on, and is served by, that remote server.

## Questions

Below Feedback sits **Questions** (`/questions`), a built-in page for every workspace, with the
number of questions still waiting for you beside its name. It is where an agent's questions go
when its change's workflow says so (**Questions: In Corvi** on the workflow, `questions: corvi` in
its file; see [workflows](changes.md#questions)): the agent posts them, each with a few options
and the one it recommends, and keeps working on its recommendations instead of stopping in its
terminal.

The page lists the workspace's active changes, those with something to answer first. Under each
are its questions: the options with the agent's recommendation selected, and a field for an answer
in your own words. Nothing is sent while you choose. **Send answers** sends the change's answers
together: an open question you did not touch confirms its recommendation, and an answered one is
sent again only if you moved its selection. Confirming a recommendation tells the agent nothing,
since it changes nothing for it. An answer that differs is put in the agent's inbox: its next
Corvi tool call ends with a line saying so, and an agent that has stopped and sits at its prompt is
given that line as a new turn, so it picks the answer up and redoes what it changes. Corvi types
the line into a Claude Code or agy window; pi and opencode take it from Corvi's extension, which
waits for it (`corvi inbox next`). You can answer again later; the agent is told again if the answer moved. A question
the agent took back reads **withdrawn** and cannot be answered.

A few questions are ones the agent cannot go on without, such as permission to go past a limit its
workflow step sets. It asks them to wait for, and stops: such a question reads **the agent has
stopped and waits for your answer**, and its first answer, a confirmed recommendation too, is put in
the agent's inbox, so it goes on from there.

A change whose agent cannot ask through Corvi is listed too, with the reason: its workflow does
not say `questions: corvi`, or it has no workflow. Such an agent asks in its own terminal, as
before. Where a terminal's questions go is fixed when it opens: after you change the setting, a
change lists the agent windows opened before it, which follow the new setting once restarted.

Nothing waits for your answers. To hold a change back until you have looked, use the workflow: a
halt before a step, or a user step ([workflows](changes.md#workflows)).

## Events

**Events** (`/events`) lists what happened in the workspace, newest first: what agents, subagents,
terminals, scripts, changes, workflows, questions, feedback and schedules did, when Corvi itself started, and when it could
not convert what an older version stored.
Filter by group and by change. Clicking an event opens the terminal it is about, or its change or project
once that terminal is gone. A terminal you closed reads "was closed", one that ended by itself keeps its
exit code, and "was stopped" is one that a signal from outside Corvi ended.

The server records the events, also while no page is open, as one line of JSON each in a file per day
(in UTC): `~/.local/state/corvi/events/<day>.jsonl`. Only you can read them, since an event can quote an
agent's last message, and a day is kept for 30 days. A remote workspace's events are kept by its own
server. An agent that reports its status only through the terminal's own escape sequence, not through
`corvi status`, has no events of its own.

`corvi events list` prints the same: in a change's terminal that change's events, in a project's
its workspace's, and elsewhere everything. `--everything` lifts that limit, `--change` names another
change, `--kind` (repeatable) and `--limit` narrow it, and `--json` prints the events as data.

Which events also notify you is a setting: see [notifications](terminals.md#attention-notifications).

## Desktop and browser

The desktop application shows the same page as a browser, with native window controls, notifications,
dialogs, and external-link handling.

## Links

A web link — in a terminal, or on Corvi's own pages (the dashboard, an issue, a feedback entry) —
opens on a click as **Settings → Window** says, one setting for each: **Open in a Corvi tab** (a
browser tab of the change on screen, which then shows; the default), **Open in your browser**, or
**Do nothing**. Away from a change, or in a finished one, a link meant for a tab opens in your
browser instead. Right-click a link for both ways whatever the setting says: **Open in Corvi tab**
and **Open in external browser** (and, on a page, **Copy link**). In a terminal a drag over a link
still selects it, and a hyperlink a program prints opens the same way as an address it prints.

The context-menu setting controls the browser/desktop right-click menu, including the terminal's
own menu and a window tab's menu. See [terminals](terminals.md) for keyboard and clipboard
shortcuts.
