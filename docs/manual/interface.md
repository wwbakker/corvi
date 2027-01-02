# The interface

![A project and the column beside it](../images/home.png)

When Corvi opens, its raven flies in and lands on the icon at the top left, and the column and the page fade in all the while.
That takes half a second, while the server starts behind it. A click or `Escape` ends it at once, and so does a key that does something.
**Settings → Appearance & Behavior → Appearance** has a slider for how long it takes, by tenths up to a second and
then by seconds up to 10, and **Play** to see it. At 0 Corvi opens without it.

## Navigation

The left column is a tree of your work: each workspace, its open [projects](#projects), and under a project its changes that
are not finished, ideas too, the oldest first. A workspace has a tree as its icon, a project a nest and a change an egg, and a dotted
line goes around all that is in a workspace. Changes in no project are under **Projectless** in their workspace, which is there only while
there are any. A click on a workspace or a project opens [its page](#the-page-of-a-workspace), and the arrow with the icon before it
folds what is under it, which Corvi remembers on this computer. A workspace or a project with nothing under it has no arrow. **Projectless** folds too, and has no page. "2 closed projects" at the end of a
workspace leads to where you [open them again](#open-and-close-a-project).

The green **+** on a workspace starts a new change in it, in the project you used last there. A change you had begun in that workspace
stays in its project; one you had begun in another comes along with its text.

Each change shows how it stands as a coloured bar, an activity icon (a robot when it has an agent window, green while one is working,
yellow while one waits for you; click it to open that window), its builds (▶), its [workflow](changes.md#workflows) step, and how many of
its questions are open. The bar and the step have the [colour of that step](changes.md#workflows), and are green when the workflow is
finished. A step that waits for you counts in the red number. Without a workflow, or with one that is turned off, the bar is grey and there is
no step.

The changes of a project that are [inactive](changes.md#inactive-changes) are behind a row at the end of it, such as "2 inactive". It is folded
until you open it, which Corvi remembers on this computer. They have a faint line each, without numbers: nothing of them waits for you.

A project has an icon for its own agents and terminals, as a change has. A click on it opens the one that matters most: an agent before
a shell, and one that waits for you before one that works.

A project has two numbers when something waits for you. The yellow one counts what is stopped until you do something: its agents
that wait, and its [schedules](#schedules) that need approval. The red one counts open [questions](#questions). While a project is
folded, the numbers count its changes too, as they do on a folded **Projectless**, and a folded workspace counts everything in it.

Below the tree are the pages about all of your work: **Change archive** has the finished changes, **Azure DevOps** is there when a
workspace uses it, **Leftovers** lists the directories that finished or abandoned changes left in the changes root or in the
archive and is there only while there are any, and **Events** lists [what happened](#events).

**Change archive** has 50 changes on a page, and the one that finished last comes first. **Older** and **Newer**, over and under the
list, turn to the others. **Search** finds a change by its id, title, project, state, date or branch. It does not look in plans. A
narrow window leaves the project out of the rows.

**New change** on **Change archive** starts one in the project you used last. You can pick another project, or none, in the wizard.
When Corvi starts, it opens the project you used last, at its [backlog](#backlog).

The bottom row holds Settings, **New backlog entry** ([Backlog](#backlog)), the power control
([Power down when done](terminals.md#power-down-when-done)), the update icon
([updates](install.md#updates)), and, when the running terminal host is not the one this server would
have started, a restart icon ([terminals](terminals.md#sessions-and-attachment)). Drag the column's
edge to resize it; a wide one gives way while the window is small. On a narrow window it is a drawer with a toggle.

An unfinished wizard is in the tree, in the project it is for or under **Projectless**, as **New idea** or the title you typed; opening it
restores its draft. Beginning one, or giving it another project, unfolds what it is in; folding that again hides it, as it hides a change.

A page says at the top what it is of, by its icon and its name, with **Workspace:** or **Project:** before the name of those. A click on
the name gives it another one, and so does **Rename…** in **Actions** of a change or a project; the id and the folders stay as they are.
In a narrow window the name comes first: the branch of a change goes, or the word before the name, and then the button to its
project is an icon alone. In the narrowest the words of the step
and the state are cut off too, and the icon of the page goes.

Selecting a change opens its **Plan**, or its **Questions** while one waits for your answer. Its views (**Plan**,
**Workflow**, **Dashboard**, **Files**, **Questions**) open beside its terminal [where both fit](#change-views), and clicking a view's button again
hides it. The arrows at the bottom of the column are Back and Forward, also with `Ctrl+Space` and then `N` or `M`.
Resting the pointer on any button that is only an icon says what it is; at the bottom of the column also its keys.
Coming back to a change lands on the view you last had open there, or on its terminal alone when you had put the view
away, until the app restarts; with a question open it lands on that first. A question that comes while you are in the
change moves nothing: the number on its **Questions** says it. A restart opens on the page you were on (of a backlog the list), and otherwise Corvi
opens at the project that you used last. Leaving a page or exiting Corvi with unsaved edits asks
first ([saving settings](configuration.md#saving-settings)). An idea, a backlog entry or a comment that you began stays while you go to
other pages, and is asked about when Corvi ends.

Arriving at a change or a dashboard never starts a terminal: only **+**, its leader key, or work you
started does. A window you open becomes the current one; one opened by background work (a script run,
a subagent) leaves the terminal you are looking at selected.

A remote workspace that cannot be reached is grey and marked **unavailable**. It stays selectable, and shows its
last known data ([unavailable workspaces](configuration.md#remote-workspaces-that-are-unavailable)).

### The icon in the tray

Corvi has an icon in the tray of a Linux desktop, and in the menu bar of macOS. **Closing the window leaves Corvi there**: its server,
your notifications and what you did not save yet go on. A click on the icon brings the window back (on macOS
it opens the menu), and so does starting Corvi again, a click on a notification, or on macOS a click in the Dock. Where there is no tray to show the icon, closing the window closes Corvi.

**Starting Corvi while its window is open** brings that window to the front. On Linux, **New window** in the menu of Corvi's entry in
your desktop's launcher opens another one beside it, and so does `corvi start --another`. On a Linux desktop other than Hyprland and
Sway, Corvi cannot bring a window on screen to the front, and starting it again opens another one.

While a [question](#questions) or an agent waits for you, in any workspace, the icon has a yellow dot. The first row of the menu says how
many there are, and leads to them.

The menu also has:

- **Open**, which brings the window back or to the foreground. For a window that is only behind others it is there on macOS, Hyprland and
  Sway: other desktops do not let Corvi do that.
- **Terminal host**, with the number of terminals that are active, and **Restart**. That ends every shell and agent, so it asks first when
  there are any.
- **Server → Restart**, for Corvi's own server. Terminals and agents go on.
- **Exit**, which ends Corvi. It asks first when something you began would be lost. When terminals are active, you choose between leaving them running and ending them first. `Cmd+Q` on macOS
  does the same, and so macOS asks too when it shuts down.

Windows that are open together share one icon. The one that has it stays in the tray when you close it, and is the one that Exit
closes; closing another only closes that.

## Keyboard

Press `Ctrl+Space` and every control on screen can be reached with a key: the column's entries along
`Q W E R T Y U I O P`, the page's controls along `A S D F G H J K L`, and the column's bottom row on `Z X C V B N M`. Press
one and it does what the control does. A key with a frame around several controls numbers them.

**The keys stay up while there is nothing to type in**, so you can go on to the next page or control. They go when the
keyboard is in something of its own: a terminal, a text field, a tree of files or a dialog. A terminal or field you were typing in
gets the keyboard back after a key, if it is still on the page. `Escape` or `Ctrl+Space` leaves the mode, also from numbers or
a menu.

`Q` selects the whole tree, and from there you go down it with numbers:

- The first picks a workspace, the next a project of it or **Projectless**, and the next a change of that. What the next number picks
  has it in orange, and what the number after that picks has it in grey. When there is only one to pick, it is selected by itself.
- What you select is opened, and the keys stay. The letters work too, for a view or a terminal of it. **Projectless** has no
  page, so its workspace is opened.
- `Up` and `Down` go to the one before or after it in the same list, and from the last to the first. `Right` unfolds a workspace or a
  project and `Left` folds it. Where there is nothing to fold or unfold they go into it and out of it, as in a tree of files.
- `Enter` leaves the mode there. Back then leads to where you were before `Q`, not through all you passed.

The other keys of the column and of a group:

- `W` starts a new change in the workspace you are in, or else in that of the project you used last. `E` is **Change archive**, and
  the pages after it have `R`, `T` and `I`. `N` and `M` are Back and Forward, the last two of the bottom row; `B` is the restart icon of
  the terminal host, when it is there.
- In a group, `1`–`9` and `0` pick one. The arrows go through all of it, `Enter` picks, and `PageDown` and `PageUp` go to the
  next and the previous ten, which then have the numbers. What is out of sight is scrolled to.
- The keys of a page are dealt out in the order you read it: `A` is at the top, and the next key is on the next part of the
  page. A part that is not there now leaves its key unused, so the others stay where they are. `;` is for what lies
  over the page, such as a notice with a button, and for anything no other key has.
- A dialog takes the keyboard when it opens: `Enter`, `Escape` and `Tab` work at once. `Ctrl+Space` numbers its controls. When it
  closes, what you were typing in has the keyboard again.

On a change's page:

| Key | What it does |
| --- | --- |
| `A`, then a number | The top: `1` renames the change, and then come its project if it has one, the workflow step, the state, and **Actions** |
| `S` | **+**, a new terminal |
| `D` | A terminal of the change, by number; `Shift+F10` opens the menu of the one in front, or of the one you went to with the arrows |
| `F` | **Maximize** or **Restore** the open view |
| `G`, then a number | A view: `1` **Plan**, `2` **Workflow**, `3` **Dashboard**, `4` **Files**, `5` **Questions**, or **Transcripts** of a finished change. An inactive one has both: `5` **Transcripts**, `6` **Questions** |
| `H` onwards | What is in the view, below |
| `;` | The terminal itself, to type in it; `Escape` does that too when you just came to the change |

| View | Its keys |
| --- | --- |
| **Plan** | `H` **Edit** or **View**, `J` the text |
| **Workflow** | `H` the buttons over it, `J` the drawing and its zoom, `K` the properties, `L` the history |
| **Dashboard** | `H` the notes, `J` the cards |
| **Files** | `H` the list, with its tabs, buttons, filter and tree; `J` the buttons over the file, `K` the file |
| **Questions** | `H` the questions |
| **Transcripts** | `H` the sessions, `J` the conversation |

On the other pages:

| Page | Its keys |
| --- | --- |
| **Change archive** | `A` **New change**, `S` the search and the pages, `D` the changes |
| A project | `A`, `S`, `D` and `F` as on a change, with **Actions** after its name and its workspace, and `G` its views. `H` onwards is what is in the view: under **Files** the list, the buttons over the file and the file. On **Backlog**, `H` the pickup, `J` **New backlog entry** and the filters, `K` the entries; of an open entry, `H` its buttons, state and kind, `J` its fields, `K` the comments and the pictures, `L` the repositories and the rest. On **Insights**, `H` the period, `J` what the work takes, `K` the rankings, `L` the graphs |
| A workspace | `A` renames it, `G` its views, `H` onwards what is in the view. On **Settings**, `A` also has **Save**, `H` the filter and the pages, `J` the settings |
| New idea | `A` creates it, `S` discards it, `D` the plan, `F` **Idea** or **Repositories**. On **Idea**, `G` to `L` go down the form. On **Repositories**, `G` those used lately, `H` what is over the tree, `J` the tree, `K` and `L` what you picked |
| **Azure DevOps** | `A` the workspace and the button at the top, `S` the services |
| **Leftovers** | `A` the list |
| **Events** | `A` the filters, `S` the events, `D` older ones |
| **Settings** | `A` **Save**, `S` the filter and the pages, `D` the settings |

### Text you edit

`Ctrl+C`, `Ctrl+X` and `Ctrl+V` copy, cut and paste (`Cmd` on macOS). On Linux the keys of a terminal do too: `Ctrl+Shift+C`,
`Ctrl+Shift+X` and `Ctrl+Shift+V`, and `Ctrl+Insert` and `Shift+Insert`. So `Super+C` and `Super+V` of Omarchy work whether or not
its configuration has Corvi as a terminal.

A right-click in a text of more lines, such as a plan, a file or a comment, has a menu with what can be done there: cut, copy and
paste, select all, undo and redo, and find. On what is selected it leaves the selection as it is, and anywhere else the cursor goes there.

`Ctrl+F` (`Cmd+F`) finds in the text, and replaces. **Match case**, **Whole words** and **Regular expression** go together. In a
regular expression `^` and `$` are the start and the end of a line; it has no lookahead, lookbehind or references back. What does not
read as one says why, and finds nothing. With one, **Replace with** knows `$1` and `${name}` for its groups, `\n` and `\t`, and `$$` for a
dollar sign; a group that the expression does not have stays as you wrote it. **All** is undone in one step.

### Trees

The files of a change, a project and a workspace, and the [directories you pick repositories from](#picking-repositories),
are trees with the same keys:

| Key | What it does |
| --- | --- |
| `↑` `↓`, `Home` `End`, `PageUp` `PageDown` | Move |
| `→`, `←` | Unfold, or go in; fold, or go to the folder around it |
| `Enter` | Open the file, or unfold the folder; a repository you can pick is added or taken out |
| A few letters | Go to the next name that starts with them |
| `Shift+F10` | The menu of the row, also under `…` and a right-click |
| `F2`, `Delete`, and copy, cut and paste | Where files can be changed: rename, delete, and what they say |

In the filter over a tree, `↓` or `Enter` goes to the first row it leaves.

### Picking repositories

A new idea and a change's **Repositories…** show the directories under your repositories folder as a tree. A click unfolds a
row, a repository too, so one that lies inside another is reached like any directory. `Enter`, a double-click or **Add** adds a
repository, and takes out one that was added. **Show hidden directories** shows those whose name starts with a dot. The ones used
lately are over it: `Alt` and its number adds one.

The field over the tree has the path of the selected directory. Type or paste another one there, and `Enter` starts the tree at it.
The arrow beside the field selects the directory above, and starts the tree higher when it does not show that one yet.

**New repository…** makes one: type its name, and `Enter` makes it and adds it. It comes in the selected directory, or beside it when
that is a repository; the line with the name says where. **New repository in it…**, in the menu of a row, makes one in exactly that directory. It is made on
the computer of the workspace, with an empty first commit in your name, so that a change can start from it at once, and without a
remote. A project names its repositories by their address, so for a project you make one elsewhere and give it an `origin` first.

The terminal's own shortcuts are on its cheat sheet, in the **Actions** menu, and in
[terminals](terminals.md#keyboard-and-clipboard).

`Ctrl+Space` never reaches a shell. If the mode never
opens, an input method holds the key: on macOS **Select the previous input source** (System Settings →
Keyboard → Keyboard Shortcuts → Input Sources), on Linux commonly fcitx5 or IBus. Rebind it there.

## Settings

There are settings at three levels, each on a page of its own:

- **Settings** in the bottom row is for all workspaces. It adds workspaces too, and has what is of this computer.
- **Settings** on the [page of a workspace](#the-page-of-a-workspace) is for that workspace.
- **Settings** on the page of a [project](#projects) has what a project can say.

A level that says nothing gets what the one above it says. Beside each setting is where its value is from: **set here**, **from Corvi**,
**from** a workspace by its name, **Corvi's default**, or the variable of the environment that decides. Beside **set here** a button drops
the value again, and names what you go back to.

The first two edit the config file; [configuration](configuration.md#settings-and-levels) documents its keys. Their sections sit in a tree
you can filter by name. Some sections differ from the rest:

- **Appearance** belongs to this device, not to the config file, and applies at once, with no **Save**:
  [themes](#themes), [font](#monospace-font), [text size](#text-size), and how long the raven flies in when Corvi opens. The
  font and the raven are for the next time the window opens.
- **Extensions** has the on/off switches of the level, and a section for each extension that declares
  settings.
- **Remote access** turns on the external listener and publishes it with Tailscale; **Devices** creates
  pairing codes, lists paired devices and revokes them. See [remote access](install.md#remote-access).
- **Voice** sets this computer up to turn what you say to the Android app into text, at once and with no **Save**. See
  [Voice](install.md#on-an-android-phone).
- **Workspace → Contexts** adds, renames and removes workspaces. Ticking **Hosted on another server**
  drops that workspace's local settings and shows its **Remote address**, **Remote workspace** and
  **Device token**, and a **Pair** control that fills the token. Changing the address or the remote
  workspace drops the stored token on **Save**, so the new target has to be paired again. See
  [workspaces](configuration.md#workspaces).

The settings of a workspace on another server are set there. Its page has its files, and what its orchestrators may do.

## Themes

![The themes in Settings → Appearance & Behavior → Appearance](../images/themes.png)

Corvi ships five dark themes, chosen in **Settings → Appearance & Behavior → Appearance**:

- **Dusk** (the default): the dusk sky behind frosted panels.
- **Ultramarine**: a solid ultramarine frame, a deep-navy page and translucent blue cards.
- **Raven Black**: pure black, with colour as solid blocks.
- **Spaces**: every change lights the page with its own colour pair, derived from its id.
- **Classic**: graphite surfaces and one blue accent, with no sky, glass or glow.

The choice is kept on this computer, for its window.

## Monospace font

Terminals, the plan editor, diffs and identifiers share one monospace font: the one of your system.
**Settings → Appearance & Behavior → Appearance → Monospace font** takes another one: type the family name, as
`fc-list : family` lists it on Linux and Font Book on macOS. It applies the next time the window opens, and a name that is not
installed falls back to the system's.

Programs in a terminal often print [Nerd Fonts](https://www.nerdfonts.com) icons — pi's footer,
prompts, file listings. Corvi brings a font with them, for when yours has none. It is downloaded when Corvi is built; when
that failed the icons show as boxes, until the next `bun run app:install`.

## Text size

**Settings → Appearance & Behavior → Appearance** has two sizes, kept for this device like the theme
and applied at once:

- **Terminal text size**: the text in every terminal, from 8 to 32 pixels (13 by default). In a
  terminal, Cmd/Ctrl `+`, `-` and `0` make it larger, smaller and the default again, and so do
  **Larger text**, **Smaller text** and **Reset text size** in its right-click menu.
- **Interface size**: everything in the window, terminals included, from 80% to 200%, and to 150% on Linux. Outside a
  terminal the same keys change it. A large size in a small window gives the narrow layout, with the navigation column
  as a drawer.

## Change views

A change's page has its name, id and branch in a title row, with its workflow step, its state and the
**Actions** menu. Below it are its tabs: **+**, then its terminal windows, in an order you set by dragging.

The views open one at a time, beside the terminal when the page has room for both, and otherwise on the whole page; the shells
keep running. How much room a view needs depends on the view: in a window of 1280 pixels the plan and the dashboard are beside the terminal, while the
workflow and **Files** have the page, and in one of 1920 each of them is beside it. Clicking a terminal's tab where both do not fit gives
the terminal the page. Drag the edge between them to resize them; where both fit, it stops before one gets too narrow.

The button beside the view's name gives the open view the whole page, and the views you open next too, until you
press it again or hide one. Where both do not fit by themselves it puts them beside each other all the same, until you open another view; in a
very narrow window it goes to the terminal. A change with no window always shows a view. The page of a project works the same.

- **Plan** is `PLAN.md`. **Edit** shows its Markdown source: Tab indents; Escape, then Tab, moves focus on
  instead. **View** shows it [as it reads](#reading-markdown). The text follows the file when an agent or
  an IDE edits it, and when you have edits in flight it asks before either version goes away.
- **Workflow** is described in [workflows](changes.md#workflows).
- **Dashboard** is the notes and the status cards. Cards load independently, so one slow integration
  does not block the rest; a card can show cached data while it refreshes. Its **Subagents** card lists
  the change's [subagents](subagents.md), with **Open** for a closed one, **Close** for a live one and
  **Continue** for an interrupted turn. **Review comments** has the
  [review threads](integrations.md#review-comments) that wait on its pull requests, to send to the agent.
- **Files** is described in [integrations](integrations.md#files).
- **Questions** is [what the agent asked you](#questions) about this change, to answer beside its terminal. The number on it is
  how many wait for you.
- A finished or inactive change also has its **Transcripts** ([transcripts](changes.md#transcripts)).

The **Actions** menu has its entries in groups, by name in each:

- **Change**: copy the description for a pull request, rename the change, and choose its repositories, its project and its
  **Harness profiles…** (for shell panes and subagents).
- **Finish**: complete or cancel the change, or make it [inactive](changes.md#inactive-changes).
- **Help**: the terminal cheat sheet.
- **Scripts** and **Prompts**: [those that fit the change](configuration.md#scripts-and-prompts), when there are any.

A script or prompt that does not fit the window you are on is faint, and says why when you pick it.
A finished change shows how it ended and, when cancelled, **Reopen**. An inactive one has **Activate**.

A change that was made from a [backlog entry](#backlog) says so under its title, also once it is finished, with how many other entries were
merged into that one. A click opens the entry.

A change's state is yours to choose; Corvi does not infer it from pipelines, reviews or agents.

## Reading Markdown

A Markdown document you open has two modes, **Edit** and **View**: the plan, a `.md` file in **Files**, and
one of a project or a workspace, where a file with an editor of its own has **View** beside **Form** and
**Text**. `Ctrl+E` (`Cmd+E` on macOS) in the document switches between its source and **View**. They show the
same draft at the same place, and the next document opens in the mode you chose last; files with an editor
of their own remember theirs apart from the rest. Scripts have no **View**: what they
hold is code.

In **View**, web links open where your link setting says, and a link to a heading scrolls to it. In
**Files** of a change, a project or a workspace, a link to another file of the same checkout, project or workspace
opens it. Images are shown as links, and a document's own HTML as text, so reading a document never loads or runs
anything it names.

## The page of a workspace

A click on a workspace opens its page. The buttons at the right edge are its views:

- **Projects**: the open projects, each with a mark while an agent works or waits in it, and the closed ones. **New project** and
  **Import…** make one.
- **Files**: [all files of the workspace](configuration.md#the-configuration-files), such as its workflows, prompts, scripts and profiles, and what Corvi ships
  ([Examples](configuration.md#the-examples)) to copy from.
- **Settings**: the workspace's own [settings](#settings), among them what the
  [orchestrators](#automated-pickup-and-the-orchestrator) of its projects may do together.

## Projects

A change ends. A **project** is the place for what does not: notes, research, a plan for several
changes, an agent that keeps working on one subject. It belongs to a workspace, and has a folder of its
own, a list of repositories it is about, terminals, and changes.

A project is in the column, under its workspace. Its page is like that of a change: its terminals are tabs, with **+** for a new
one, and beside them is one of its views. The buttons at the right edge open a view, and put it away again. A project
opens at its **Backlog**, and as long as Corvi runs it comes back with the view you last had open there. **Actions** makes a new
change in the project, renames or closes it, and has its scripts and prompts.

- **Backlog**: what is still to be done for the project ([backlog](#backlog)), and the agent that turns the marked entries into changes
  ([automated pickup](#automated-pickup-and-the-orchestrator)).
- **Overview**: `PROJECT.md`, to read and edit, with the project's repositories and its last commit.
- **Changes**: all of its changes, the finished ones too. **New change…** under **Actions** opens
  the wizard with the project and its repositories filled in; a draft you had begun keeps what it has, and gets only what it lacks.
- **Files**: the files of the project and, under them, those of its workspace, which count for it too. Where both have a file of
  one name, the workspace's says **project's is used**. A change to a file of the workspace is a change for all of its projects.
  Last are the [examples](configuration.md#the-examples) that come with Corvi, to copy from.
  Scripts, prompts, workflows, profiles and skills are [configuration](configuration.md#the-configuration-files).
- **Schedules**: what Corvi starts by itself in this project ([schedules](#schedules)).
- **Insights**: what the commands of its agents and its CI take, day by day, and what its changes took ([insights](#insights)).
- **Settings**: the workflow its new changes start on, and the profiles of its terminals and subagents. Each is kept in `PROJECT.md`, and says
  where its value is [from](#settings). Below them are the workflows, prompts, scripts and profiles that count here.

**Copy to…**, in the menu of a file or a folder, puts a copy in another project or workspace.

The terminals open in the project's folder, and take shells and agents as a change's do. Subagents are a change's.

The folder is `~/corvi/projects/<workspace-id>/<project-id>/`, plain files you can open with anything.
`PROJECT.md` is the whole record: its text says what the project is about, and its frontmatter holds the rest.
The project's agents read it first, and so do those of its changes.
Editing the title there renames the project; the folder keeps its name.

| Field | What it says |
| --- | --- |
| `title` | the project's name |
| `repositories` | the addresses of its repositories |
| `defaultWorkflow` | the workflow a new change of the project gets, before the workspace's |
| `harnessProfileDefaults` | the profiles, `user` for terminals and `subagents`, before the workspace's |

You pick a repository by its folder, and the project keeps the address of its `origin`, without a login that is in it. A
repository without one is refused. The SSH and the HTTPS address of a repository are the same to Corvi. It finds the clone by
itself: the one the workspace's changes used last, or else the nearest in the workspace's `repositoriesDirectory`,
where it does not look in hidden folders or in other repositories. One it cannot find says **Not on this computer**;
**Clone** puts it there. A folder in a record of an older Corvi became an address where the repository has one, and is
marked where it has none.

Corvi keeps the folder's history by itself, in a git repository of its own: it commits what changed once
the files have been left alone for a minute, or after ten minutes when they never are. A file you save in Corvi
is committed at once. The history stays on this computer, unless you share the project.

- The history keeps what was in a file after you delete it, a password you pasted too.
- A repository you clone into the folder would be recorded as a link, not as its files: add it to the
  project's `.gitignore`.
- What your own git ignore file names (`~/.config/git/ignore`, or your `core.excludesFile`) stays out of the history too. The
  Overview names them, or the first five and how many more there are. To keep one after all, add it to the project's
  `.gitignore` with a `!` before it: `!PLAN.md`.
- When git does not say within 10 seconds which files there are, **Files** lists what Corvi can read on disk, also
  what git ignores, and says why. **Try again** reads them again. **Delete** then warns that all of it may be
  lost. A change's checkouts do the same.
- A new file over 50 MB is not committed, nor is anything else until you move it away or ignore it. The
  Overview says so.

**Share a project** to have it on several computers, or outside this one. **Share…** on the Overview asks for the
address of a repository, which has to be empty or have this project already. From then on Corvi pushes every commit there,
and takes in what others pushed: when it starts, when you open the project, before a push, and every five minutes.

- The whole history goes out: all that was ever in a file, a password you deleted since too.
- Whoever can push there can change what agents on your computers are told. A prompt or script does not run
  [by itself](#schedules) before you approve it on the computer that would run it.
- Corvi never merges. When both sides have new commits it stops pushing and taking in, goes on committing, and says so on
  the Overview. **Open terminal** there, merge, and Corvi goes on by itself.
- A new file from there never takes the place of one of yours that is not in the history, such as one in `.gitignore`: the
  Overview names it, and Corvi goes on once you moved it away.
- Git cannot ask you for a password: use an SSH key, or a credential helper that has the login. What git says when the
  repository refuses or cannot be reached is on the Overview, and Corvi tries again at the next check.
- **Stop sharing** leaves the repository as it is, and Corvi no longer looks at it.

**Import…**, on the page of a workspace, clones a shared project from its repository into a workspace, under the name of the
repository. One without a `PROJECT.md` is refused. It then lists the scripts (query scripts too) and harness profiles that came with
it: read them before you use them.

### Open and close a project

**Close** a project that you do not work on now: with **Close project** on its Overview or in its **Actions**, or on the page of its
workspace. It and its changes are then nowhere in Corvi but in the list of closed projects there: not in the column, the counts
or **Change archive**. Its schedules do not run, its backlog is not picked up, its CI is not measured and
its files are not committed or shared. When terminals are open in it or in its changes, Corvi asks before it ends them.

**Open**, in that list, brings all of it back as it was. Nothing is deleted by closing. To delete a project, delete its folder.

Closed is kept by the workspace, on the computer that hosts it. So a project is closed on every device that looks at that
workspace, and a [shared](#projects) one can be open on another computer.

`corvi project <list|show|create>` lists and makes them from a shell (`list --closed` lists the closed ones too), and agents have it as a tool
([agent tools](install.md#agent-tools)).

### Schedules

A **schedule** starts a prompt, a script or a workflow at set times, such as updating the dependencies every Monday at nine.
**New schedule** on the project's **Schedules** tab asks which one, and when. It offers those of the project and of its workspace:
write one first in the [files](configuration.md#the-configuration-files) when it is not there yet. The tab shows when each schedule
runs next and how its last run went. There you turn one off and on, change it with **Edit…**, take it away with **Delete…**, and
start one with **Run now**, which leaves its own times as they are.

Under the schedules Corvi suggests a prompt that it ships for this,
[**Improve development speed and quality**](configuration.md#scripts-and-prompts). **Schedule it…** copies it into the workspace when it is
not there, and opens the dialog filled in, for every Monday at nine. Nothing is scheduled before you have read it and pressed
**Create and approve**. The suggestion goes once a schedule of the project starts it, or when you [turn its file off](configuration.md#turning-a-file-off).

A run is in the project itself, or in a new change:

- **In the project.** A prompt opens a terminal of the project with a new agent, on the project's default user harness profile or
  else the workspace's, whatever `target`, `start` and `submit` say. For work on a repository's code the agent makes a change
  in the project with an agent of its own, on the project's `defaultWorkflow` unless the text names another. A script runs in a
  terminal of its own, and follows its `notify` and `keepOpen`. The terminal is closed as the next run starts.
- **In a new change.** With **Make a new change for each run** you choose its repositories and write its plan. Corvi makes the
  change, called after the schedule and the day, with a checkout of each repository, and starts the workflow, the prompt or the
  script in it. A workflow always gets a change, and so does a prompt or a script that is offered in changes only. One
  that is offered in projects only never gets one. Each repository has to be
  on this computer already.

Both start behind what is on screen, and know nothing of earlier runs. The tab links to the terminal and to the changes that
a run made.

- A run is skipped until the one before it is finished: its script or agent has stopped, and the changes it made
  are completed, cancelled or inactive. An agent that waits for your input is not finished.
- Schedules run while Corvi does. When a time passed while Corvi was closed or the computer slept, one run
  starts once it is back, however many times passed. Corvi does not wake the computer.
- A schedule that is new, gets other times, is turned on or is approved counts from then. In a closed project
  none runs, and one that is due while it is closed is not made up for.
- A run starts on time, also when `orchestratorMaxActive` changes are working. With **Wait while the workspace has its maximum
  of changes working** it waits until fewer are. The changes it makes count as any other.
- A run that cannot start is not tried again. You get a notification, and the tab says why. When it had made its change
  already, the next run waits until you have completed or cancelled that, or made it [inactive](changes.md#inactive-changes).
- When a repository of its changes is no longer one of the project, a schedule does not run, and the tab says so.

A schedule is of the computer that it was made on, runs there, and goes by its clock. It is kept there and not in the project's
folder, so a [shared](#projects) project does not bring its schedules along. When you move or rename the file that it starts in
Corvi, it follows.

In an earlier Corvi a prompt or a script said itself when it runs, with `cron` and `cronRunner`. The first start of this one makes
schedules of those that this computer ran, with their runs and approvals, and takes the fields out of the files. The files of other
computers it leaves as they are.

#### Approval

A project can come from another computer, and somebody else can change it. Therefore nothing in it runs by itself
until you have approved it, on the computer that runs it. The Schedules tab says **Needs approval** and
shows all that would run, or what changed since you approved it last. You get a notification, once for each version.

- An approval is for the text exactly as it is, and for a workflow for all of its steps, also those with a file of their own.
  After any change it needs another one.
- Until then it does not run, with **Run now** neither. The times that pass are not made up for.
- The dialog of a schedule shows what you have not approved yet, and its button then says **Create and approve** or **Save and
  approve**.
- An approval counts for every schedule of the project that starts the same file. A prompt or a script of the workspace is approved
  once, for all of its projects; a workflow of the workspace for each project, which can have steps of its own in it.
- The [editor](configuration.md#the-configuration-files) has **Save** and **Save and approve** for a prompt or a script of the
  project that runs by itself. The second is there when you approved the file before, or have its whole text in front of
  you, under **Text**. `Ctrl+S` only saves.
- A script of the project with [`onCreate`](configuration.md#scripts-and-prompts), or that a
  [step of a workflow](changes.md#steps-that-corvi-does) runs, needs an approval too, and is on the same tab, under **Without a click**.
- You can approve from another computer, through a [remote workspace](configuration.md#workspaces), which is
  paired. No command and no tool of an agent approves.

An approval does not cover another file that a script starts, or the harness profile that an agent gets.

`corvi project schedule <list|run>` lists and runs them from a shell, and a change's or a project's agent has it in
its `project` tool.

### Insights

What does the work of agents take, what does the time go to, and does it get better? The project's **Insights** tab answers that for a
period that you pick at its top, from a day to a year. Up to 3 days it goes by the hour.

**What the work takes** is one card for many questions, such as how many tokens a change takes with each model:

- **Show** is what you want to know: the time, how long it waited for you, the time of the CI, tokens, review rounds, commits or lines changed.
  Where there are [trials](changes.md#trials) it can be their score too.
- **Count** it in all, per change or per 100 lines changed. The last two are of the changes that were completed in the period, with all that
  they took, also before it. They are medians, so that one enormous change does not decide them.
- **By** the day, the change, the model, the harness, the repository, the workflow, or what there is for this measure, such as the step or
  the kind of token. What is the same for everything is not offered. By the day it is a graph, and **Split by** gives it a line for
  each model, for example.

Click on a row to see only that: first its changes, and then one change from day to day. What you picked is after **Only**. A click there
takes it away again, and it stays when you show something else. **Open** goes to the change. Under it is what the numbers are made of,
and how many changes were left out because something is not known of them.

[Trials](changes.md#trials) of a benchmark are in what was spent in all, and never in the numbers per change of ordinary work. Count in all, by **Benchmark**, and click
on one: that compares its approaches by what the median trial took. **Score** then shows how good their results were. Each number says how many trials it is
from, and a few say little. A trial counts once it was cancelled.

Only tokens are known for each model. All the rest of a change is of the model and the harness that wrote the most in it. Time is that
of the steps of a workflow, without what is known to have [waited for you](#what-is-measured). Lines and commits are those of pull
requests that were merged on GitHub, and lines include files that a program made. What was done in one repository is divided by the lines there.

Under the card the tab ranks the commands that
agents ran and the jobs of the CI by the time that all of their runs took together, with how often each ran and failed,
its median and its slowest run. Pick a row to see how it went from day to day, and its runs, the newest first. A click on a
run opens what the agent said, when its change is finished, and else the change or the run on GitHub.

#### What is measured

It is kept on this computer, as files under Corvi's state folder (`insights/`), for 400 days:

- **Commands of agents** come from the sessions of Claude Code and Pi, also those from before you used this. Corvi reads
  what is new when an agent stops working and when Corvi starts. Only what ran in a change or a project is kept.
- **The CI** is GitHub Actions, asked with [`gh`](integrations.md) for the repositories of projects that are open:
  every half hour, and when you open the tab. It goes back 90 days the first time, and leaves you at least half of the requests
  that GitHub allows in an hour, so a busy repository can take a few hours to be complete. A run that is started again more than three
  days after it began is not seen.
- **Pull requests** that were merged come from GitHub at the same moments: how many lines each added and removed, in how many files and commits.
  A change that was completed just now has none until Corvi looks again.
- **What models took** comes from the same sessions of Claude Code and Pi: the tokens of each answer, by model, and those for
  subagents apart. That includes compacting a conversation. Opencode and Antigravity are not read, so a change that they worked on has no
  tokens here, or too few. An answer that failed took something that nobody says, and is left out. Amounts of money are not kept.
- **Steps of workflows** come from the [workflow](changes.md#workflows) of each change, also of finished ones: how long the change was
  at each step, each time that it was there, and with what outcome it left.

How long a step **waited for you** is only what is written down: a halt before it until you let it go on, a step that is yours, and a question in Corvi that the
agent stopped for. When an agent waits in its terminal, nothing says so. The step then took that long, and that it waited is not known.

These have no ranking. They are in the card at the top, and in the [graphs](#graphs-of-your-own) at the bottom.

Of a command only its name is kept: the program, what it is told to do and the names of its options, such as `bun run test …` or
`gh pr view …`. Paths, values, texts and variables are not, because they can be secrets.

- What ran in one line together (`bun install && bun run test`) is one row, with `+` in its name: how long each part took is
  not known. What only passes a result on (`tail`, `grep`) or goes to a folder (`cd`) is not named.
- Whether a line went well is what its shell said. After a pipe, that is about the last part.
- A run that was stopped is in the list and does not count in the numbers. Neither does one whose end nobody told.
- **never started** is a job of the CI that got no runner in time. GitHub calls its workflow failed, but nothing ran, so here it is no failure.
- **May include waiting for your approval**: the agent wrote down when it asked for the command and not when that began.

#### Graphs of your own

A graph under the ranking is a [query script](configuration.md#query-scripts), a file of the project or its workspace. It draws
lines, bars or a table; point at a graph or go through it with `Left` and `Right` to read its values, or press **As a table**. Where
there is no graph, the page says why: the script needs a program that is not here, failed, took longer than 30 seconds, or
printed something else than results.

Corvi comes with five: how long commands and the CI take, the tokens and the review rounds of each change, and the time that each step
of a workflow takes. A review round is a review that ended in changes requested, by an agent or by you. A new workspace has them; in another the page offers to **Add** those that are not there.

As with [schedules](#approval), nothing runs before you approved the file as it is, on this computer.

## Backlog

**Backlog** is the first view of a [project](#projects), and the one it opens at. It records issues, improvements and ideas — whether the fix belongs in
a repository, a tool, the process, a harness or Corvi itself — so they can be triaged later. Over the list is what
[picks the entries up](#automated-pickup-and-the-orchestrator).

Write an entry with the backlog icon in the column's bottom row, from any page, or with **New backlog entry** over the list. Only a short description and the **Project** it is for are required; kind (defaulting to `idea` for people and
`issue` for agents), Markdown details/examples, comma-separated tags, a change, the
repositories and screenshots (pasted) are optional. The kind is at the top: green for an idea,
yellow for an improvement, red for an issue. **Automated pickup** is on for each new entry, with the
workflow that was used last in the workspace, or else its default one
([automated pickup](#automated-pickup-and-the-orchestrator)). It needs a repository: pick one, or
turn it off for an entry that only has to be written down. **Add** (or
`Ctrl+Enter`) saves the entry; **Cancel** (or `Escape`) discards it.

The project is the one you are in, or else the one you used last, until you pick another: the menu has the open projects of every
workspace. It decides where the entry goes and who [picks it up](#automated-pickup-and-the-orchestrator), and the change that is made of the entry is in
it. Without any project, **New project…** in the dialog makes one; what you wrote stays.

An entry's repositories are the checkouts a change made from it gets. A project with exactly one repository fills that one in, when it is on this
computer. Of a project with more you pick them yourself, and they are the first that are suggested. **Recent** adds one used lately,
as a new worktree on the new change's own branch; **Edit…** opens the same repository editor as the
new-change wizard, with every other choice; its tree is behind **Browse…** there.
**Change** offers the changes of the project's workspace. Picking one fills in its repositories instead — each as a new worktree on the new change's
own branch, keeping what it starts from and merges into — and picks the change's project too. What is filled in makes place for that of the next project or
change you pick, until you edit the repositories yourself.

An agent that writes an entry (`corvi backlog create`) can name the project with `--project`. Without it, the entry is for the project of the agent's pane or its
change, or else for the only open project that has all of the change's repositories. When that is none or several, the entry is refused and the answer names the projects.

The list shows the entries of the project, newest first. It is filtered to `open` by default,
with a search box (text anywhere in the id, description, details, tags or comments, case ignored),
filters for status (`open`, `done`, `dismissed`, `all`), kind, source (`agent` or `user`) and tag,
and a checkbox that keeps only the entries marked for automated pickup. Another project begins with its open entries and no other filter.
An entry in no project is from before entries had one, or its project is gone. While the workspace has any, a menu beside the filters goes from **This project**
to **No project**, which lists those: pick a project on the page of each. Until then nobody picks an open one up.
A search of the `open` ones says that it did not search the finished ones; **Search all** searches those too.

Selecting a row opens its detail panel in the place of the list; the arrow at its top goes back. An entry of another project, such as one that this one waits for, opens
on the page of that project. The panel stays open there while you go elsewhere, also with edits that are not saved; to open another entry you
first save those, or go back to the list without them. In the panel every field — including auto-filled metadata
(machine, change, harness, agent, session), the repositories and attached images — can be edited.
Another **Project** moves the entry there; it fills in the repository of that project when the entry has none, or only the one of the project it leaves.
**Save changes** writes only the fields you edited, and is off while there are none. What an agent
or somebody else changes meanwhile shows in the open panel, except in a field you are editing:
then the panel names the field, and you either save your version over the other one or take the
other one with **Discard my edit**.

Below the details sit the entry's **Comments**: people write theirs there (**Comment**, or
`Ctrl+Enter`), agents with `corvi backlog comment`, which names the agent; `×` deletes one.
`corvi backlog set-status <id> <status> --note "…"` changes the status and keeps the reason as a
comment that says which status it came with (**marked dismissed**). A converted entry's comments are
part of its change's `PLAN.md`.

**Merge into this…** merges other entries that report the same thing into the one open: pick them
in the dialog (it lists the open entries; a search reaches the rest). The entry merged into keeps its
project, description, kind and status, and takes in each other entry's description and details (as a
"Merged from" section), its tags, the repositories it lacks, copies of its images and its comments;
when it is not marked for automated pickup itself, it takes the first mark among them. It [waits for](#entries-that-wait) what any
of them waited for. The entries
merged in become `done`, say **Merged into** with a link to it, and lose their pickup mark; their
own files stay. An entry that is already a change, or already merged, takes no part in a merge.
`corvi backlog merge <target> <source…>` does the same.

**Convert to change** creates a new change, in the entry's project, with the entry's title, a `PLAN.md`
containing the description, details, context and image links, the images copied into the change's
directory and the entry's repositories carried over as its checkouts, exactly as specified; the
entry is marked `done` and links to the new change, which opens. The change starts on a
workflow as one made in the wizard does: the template the entry was marked for pickup with, else
the default workflow of the project or the workspace, else none; a template that cannot be attached does not stop the
convert (`corvi backlog convert` says why the change has no workflow). With **Start agent**
ticked beside it (the button then reads **Convert and start agent**; `corvi backlog convert
--start-agent`), an agent is also opened in the new change on that workflow, as the wizard's
[option](changes.md#workflows) does; the choice is remembered per workspace. The change does not open then: you are back at
the list, and a notice names the change. An entry stays open while it has unsaved edits, a comment you did not post, or a dialog over it. When the agent cannot start, the
entry stays open on the page with the reason, and its button opens the change. **Delete** removes the entry and its images permanently (use `dismissed`
to keep an entry out of the default view).

An entry that became a change shows which one in the list, and how that stands: `active → PROJ-131`, `completed → PROJ-131` or
`cancelled → PROJ-131`. While the change is [inactive](changes.md#inactive-changes) its entry is among the open ones again, with
`inactive → PROJ-131`, and its page has **Activate change** in place of **Convert to change**, with the same **Start agent**. Dismiss the
entry to take it off the list; the change stays inactive. It cannot be marked done meanwhile, as the work is not. Cancelling a change does not bring its entry back.

### Automated pickup and the orchestrator

An entry that is clear enough to be worked without you can be marked **Automated pickup**: when you
write it, where that is on by itself, or later in its detail panel. The mark names the workflow template the entry's change will follow — it is required
— and needs a project, and at least one repository, because the change's agent works in its checkout. In the detail panel **Save
changes** applies it. The workflow is remembered for the workspace: the next entry proposes it. Marked entries carry a `pickup` tag in the list. **Convert to change** on a
marked entry is you taking it yourself: the mark goes, and the change is not the orchestrator's. The mark also goes when the change of
an entry is made inactive: only you activate it. Once
the orchestrator has turned an entry into a change, its mark is fixed.

Marked entries are picked up in a [project](#projects), by any agent of the project that is asked to. **Start** on
the project's **Backlog** view opens a new one for it: an ordinary terminal of the project, on the project's
default user harness profile or else the workspace's, on the prompt named
[`orchestrator`](configuration.md#scripts-and-prompts) of the project or its workspace. **Edit prompt** beside it opens that file, and
**Pick up the backlog as orchestrator** in the project's **Actions** menu opens such an agent too. It takes the entries of
its own project only, whatever repositories they name. One that two agents of a project want goes to whichever starts it first: an
entry becomes one change.

Close the agent's terminal to stop it: the changes it started keep
running. It reads the project's queue, oldest
first, and for each entry it starts: the entry becomes a change of the project (as **Convert to change**
makes it), the change gets the entry's workflow, and an agent is started in it on the "Follow the
workflow" prompt, with the change's own harness profile. Before it starts anything, it
merges the queued entries that report the same thing into one (and open entries that duplicate a queued
one into that one), so each becomes one change. It decides the order, lets an entry that would edit
the same code as another [wait for](#entries-that-wait) that one (a comment can say why), and runs a large refactor alone. What a later
session must know, it writes in the project's folder.

At most `orchestratorMaxActive` changes (3 unless set) have an agent working at once, counting a change
whose agent you started yourself; with `orchestratorMaxOpen`, at most that many are open. The
workspace's projects share these. The server refuses a start beyond either. A change whose agent waits
(for an answer, a permission, at a workflow halt, or with its work finished) holds no working slot, so
the next entry can start, after a cooldown (`orchestratorCooldownSeconds`, 60 unless set) that gives you
time to answer. For a minute after the server starts, an agent it has not heard from yet counts as
working. The view shows these counts and the changes the orchestrator started. **Settings** on the page of the workspace edits the caps and the cooldown
([settings](configuration.md#workflow-templates-and-workflow-steps)).

#### Entries that wait

An entry can wait for other entries of its workspace and for changes on the same server. The orchestrator cannot start it
until all of them are finished, and then it can without anybody touching the entry. **Wait for…** under **Waits for** in the detail
panel picks them from the open entries and the changes that are not finished, `×` takes one off, and **Save changes** applies it. On the
command line that is `corvi backlog update <id> --waits-for <id>`, with the flag once for each; it sets the whole list, and
an empty one (`--waits-for ""`) clears it.

Each one says how it stands:

- **finished**: a change that is completed, or an entry that is done. An entry that became a change is finished once that change is
  completed, and one that was merged into another once that other is.
- **waiting**: not finished yet, or an inactive change. Reopening a change makes what waits for it wait again.
- **stuck**: the change was cancelled, the entry was dismissed, or it is gone or cannot be read. The entry stays held until somebody
  puts that right, takes this one off or picks something else: whether the work still makes sense without it is not for Corvi to say.

In the list such an entry carries **waits**, or **stuck** in yellow. Entries cannot wait for each other in a circle, neither directly nor through others
or a merge: saving that is refused. Only the pickup is held: **Convert to change** works on an entry that waits.

An entry that others wait for lists them on its own page. The questions before deleting it and before cancelling its change name those that
would be stuck, and so do `corvi backlog set-status <id> dismissed`, `corvi backlog delete` and `corvi change cancel`. None of them is refused for it.

`corvi orchestrator queue` says which entries can start and which wait for what, `start` refuses one that waits and says why,
and `await` answers when one is released or gets stuck.

#### While it works

It does not reach into a running change: a change that waits is yours to answer. The agent itself is one like any
other: it notifies you when it is done or needs your input, and
[Power down when done](terminals.md#power-down-when-done) waits for it while it works.

Every agent in the project's terminals has the same tools, so any of them, a [scheduled](#schedules) one too,
picks up marked backlog entries when you ask it to. The
`orchestrator` operations (`queue`, `status`, `start`, `await`) are on the command line as
`corvi orchestrator …` ([install](install.md)). Like `subagent await`, `orchestrator await` keeps
asking through a server that is out of reach for a moment; only one still out of reach after five
minutes ends it, with exit 3 and the call that awaits again.

Entries are stored on the machine that hosts the workspace, one JSON file per entry with its images
in a sibling directory: `~/.local/share/corvi/workspaces/<workspace-id>/backlog/<id>.json` (and
`<id>/`). A remote workspace's backlog lives on, and is served by, that remote server. An entry you delete stays in the
[history of the workspace](changes.md#earlier-versions-of-plans-and-answers).

## Questions

The **Questions** view of a change has what its agent asks you, with the number that still waits beside its name. That number is
on the change in the column too, and the [tray](#the-icon-in-the-tray) leads to a change that has one. It is where an agent's questions go
when the change's workflow says so (**Questions** on the workflow, set to **In Corvi, without stopping the agent**, `questions: corvi` in
its file; see [workflows](changes.md#questions)): the agent posts them, each with a few options
and the one it recommends, and keeps working on its recommendations instead of stopping in its
terminal.

Each question has its options, with the agent's recommendation selected, and a field for an answer in your own words. Nothing
is sent while you choose. **Send answers** sends the change's answers together: an open question you did not touch confirms its recommendation, and an answered one is sent again
only if you moved its selection. Confirming a recommendation tells the agent nothing, since it changes nothing for it.
An answer that differs is put in the agent's inbox: its next Corvi tool call ends with a line saying so, and an agent
that has stopped and sits at its prompt is given that line as a new turn, so it picks the answer up and redoes what it
changes. Corvi types the line into a Claude Code or agy window; pi and opencode take it from Corvi's extension, which
waits for it (`corvi inbox next`). You can answer again later: the agent is told when the answer differs from the last
one it read, or from its recommendation when it read none. So an answer you take back before the agent read it tells
it nothing. A question the agent took back reads **withdrawn** and cannot be answered.

A question is drawn [as Markdown reads](#reading-markdown). Drag over it to select a part, click twice for a word or
three times for a paragraph, and copy that with `Ctrl+C`. A right-click has **Copy question** too, which copies all of
it as Markdown; `Shift+F10` opens that menu when the question has the keyboard.

A few questions are ones the agent cannot go on without, such as permission to go past a limit its
workflow step sets. It asks them to wait for, and stops: such a question reads **the agent has
stopped and waits for your answer**, and until the agent has read an answer, any you give, a confirmed
recommendation too, is put in its inbox, so it goes on from there.

A change whose agent cannot ask through Corvi says why: its workflow does
not say `questions: corvi`, or it has no workflow. Such an agent asks in its own terminal, as
before. Where a terminal's questions go is fixed when it opens: after you change the setting, a
change lists the agent windows opened before it, which follow the new setting once restarted.

The questions of an [inactive change](changes.md#inactive-changes) count nowhere. You can read and answer them in its own
**Questions** view, and they count again once it is activated.

Nothing waits for your answers. To hold a change back until you have looked, use the workflow: a
halt before a step, or a user step ([workflows](changes.md#workflows)).

## Events

**Events** lists what happened in all of your work, newest first: what agents, subagents,
terminals, scripts, changes, workflows, questions, backlog entries and schedules did, when a checkout could not be removed
and why, when Corvi itself started, and when it could not convert what an older version stored.
Filter by group, by change and by project. Clicking an event opens the terminal it is about, or its change or project
once that terminal is gone. That of a closed project stays in the list, and leads to the page of its workspace. A terminal you closed reads "was closed", one that ended by itself keeps its
exit code, and "was stopped" is one that a signal from outside Corvi ended.

The server records the events as one line of JSON each in a file per day
(in UTC): `~/.local/state/corvi/events/<day>.jsonl`. Only you can read them, since an event can quote an
agent's last message, and a day is kept for 30 days. An event of a change says which project the change was in. A remote workspace's events are kept by its own
server. An agent that reports its status only through the terminal's own escape sequence, not through
`corvi status`, has no events of its own.

`corvi events list` prints the same: in a change's terminal that change's events, in a project's
its workspace's, and elsewhere everything. `--everything` lifts that limit, `--change` names another
change, `--project` (with `--workspace`) a project and its changes, `--kind` (repeatable) and `--limit` (100 when not given, 500 at most) narrow it, and `--json` prints the events as data.
When there are older ones, the last line says so.

Which events also notify you is a setting: see [notifications](terminals.md#attention-notifications).

## Links

A web link, in a terminal or on Corvi's own pages (the dashboard, an issue, a backlog entry), opens in your browser on a
click. **Settings → Window** has a setting for each, to do nothing instead. Right-click a link to open or copy it whatever
the setting says. In a terminal a drag over a link still selects it, and a hyperlink a program prints opens the same way as
an address it prints.

The **Right-click menu** setting turns the menus of links, terminals, their tabs and the texts you edit off. The keys of a terminal are in
[terminals](terminals.md#keyboard-and-clipboard).
