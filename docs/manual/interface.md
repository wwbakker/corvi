# The interface

![The changes list](../images/home.png)

## Navigation

At the top of the left column is the brand row: the raven and **Corvi**. Below it are the change
overview, ideas and active changes. Each change is two lines: its name, with its state as the bar
down the left, and under it an activity icon (a robot when it has an agent window, a terminal
otherwise; green while one is working, and clicking it opens that window), its builds (▶) and its
workflow step (see [workflows](changes.md#workflows)), marked when the workflow is halted waiting
for you. The workspace switcher sits beside the
**Workspace** heading, with the pages that belong to that context. A waiting
agent shows as the change's dot in the list and on its terminal tab, not as an entry of its own.
Among the pages are **Feedback** and, below it, **Questions**, which counts the questions agents
asked that you have not answered (see [Questions](#questions)), and **Events**, what happened (see
[Events](#events)).
At the bottom sit Settings — a gear — **New feedback** (see [Feedback](#feedback)), the power control (see [Power down when
done](terminals.md#power-down-when-done)), the terminal host's restart icon, and the update icon:
yellow when a new version of the app is waiting, grey when there is none, and absent when this run
cannot update itself (see
[install](install.md#updates)). The restart icon is absent unless the running terminal host is not
the one this server would have started — another checkout's, or another build's — and it asks
before it ends anything (see [terminals](terminals.md#sessions-and-attachment)). The column is
resizable and remembers
its width in the browser. On a narrow window it becomes an overlay drawer instead: a toggle opens
and closes it, as do choosing something, clicking the backdrop, pressing Escape, and widening the
window. While it is closed the content owns the window, rather than sitting below the column.

Ideas are separate from work in progress. An unfinished wizard appears as **New idea** or the
title you typed; opening it restores its draft. Only one destination is highlighted: a change, the
draft being edited, or a page.

Selecting a change opens its **Plan** — the first of its views. **Plan**, **Workflow**,
**Dashboard** and **Files** are views of that change, in a strip down the right edge of its page;
its terminal windows are tabs in the row under its title, and the activity icon in the navigation
column opens the one that matters most. A view opens in a panel beside the terminal; clicking its
button again hides it. Each view has a URL, so deep links, reload, and browser Back work.
Coming back to a change's overview — from a terminal window, or by opening the change again —
lands on the view you last had open there (or on the terminal alone, if you had hidden it), within
the running app: restarting opens the plan again. Leaving Settings with unsaved edits asks first however you go — clicking or Back — see
[configuration](configuration.md).

A terminal window is created only by an explicit open. **+**, or its leader key, opens the dialog
that creates one, normally in the current window's working directory, and the window it opens
becomes the current one; a change with no window and no browser tab shows one of its views over the
whole page, under that **+**, and nothing is started just by arriving at the page. Opening a dashboard does not
start a terminal either. Background work that opens a window — a script run, a subagent — leaves
the terminal you are looking at selected.

A remote workspace that cannot be reached stays selectable in the workspace menu; the menu and
the selected workspace's label suffix it **(Unavailable)**, while its retained changes stay in the
navigation column without a suffix of their own. Its last known
data is what you see until it recovers (see
[configuration](configuration.md#remote-workspaces-that-are-unavailable)).

## Keyboard

Everything the column offers, and the controls of a change and of the wizard, can be reached from
the keyboard without memorizing a list: press `Ctrl+Space` and each of those controls grows a small
keycap — the column's entries along `Q W E R T Y U I O P` from the top down, the current view's
controls along `A S D F G H J K L` from the left, and the column's bottom row on `Z X C V B`. The keys
follow where the controls are, not what they are called, so they move with the layout and a control
that is not there takes no key. In the column they share one lane, so the keys read as a single
rail however far each entry reaches. Press one and it does what the control does. On the pages with
no keys of their own — the overview, Configuration, Settings — the column's keys are still the
way around.

The groups are picked from a key on the group itself: `E` sits at the middle of the **Ideas** list,
`R` at the middle of **Changes** (an open menu is numbered as soon as it appears). A group is boxed
while the keys are showing, and a group with nothing in it takes no key and no box. A group with one
item goes straight to it; a longer one is numbered `1`–`9` and `0`, with the arrows to walk it and
`Enter` to choose. Picking an idea or a change leaves the keys up — it is somewhere to go, so the
next key is the view or terminal you were on your way to. A terminal or a menu item ends the mode,
because that is where you type or where the action is. The view's own keys sit above their
control's trailing corner, in the line over the tabs, where they cover neither a label nor an icon;
the views' numbers sit in the top corner of their buttons in the strip.

On a change's page the views are one key: `A` numbers them, so `A` then `1` is **Plan**, `2`
**Workflow**, `3` **Dashboard** and `4` **Files**, then any other extension views (and a finished
change's **Transcripts**) in the strip's order. `S` is **+**, and its dialog opens with the keys it
answers to showing. `D`, over the window tabs, opens **Select terminal**, the change's windows one
row each with the icon, the name and where it is, and its browser tabs among them with their
addresses, in the tab row's order. A digit `1`–`9` picks a row (`0` the tenth), the
arrows walk the list, `Enter` opens the row they are on, and `Esc` closes it without moving.

The title row's menus come after the row: `F` the workflow's current step, `G` the state, `H`
**Actions**. `J` is the open view's **Maximize**, or **Restore** while it is maximized. A key whose
control is not there — no windows to pick from, no workflow, no view open — does nothing, and the
others keep their letters.

In the **Files** view, `N` numbers the **Git** and **Files** tabs, `M` is **Go to file…** and `L` hides
the list or shows it again (hidden, it leaves `N`, `M` and `K` nothing to reach). `L` does the same for
the file tree on the **Configuration** page. With
**Files** open, `K` numbers the browser's controls: the path, the toolbar and the filter.

`Escape` puts a layer away at a time — a number selection, then an open menu, then the keycaps
themselves — and `Ctrl+Space` leaves the mode outright. `[` and `]` are Back and Forward while the
keys are showing. A key that has nothing mapped does nothing. The mode does not open while a dialog
is: that dialog's own keys are the whole surface then. On a narrow window the column opens as the
drawer while the keys are up.

The terminal's own chords — find, text size, copy and paste — are on its cheat sheet, which
carries this section's keys too (see [terminals](terminals.md)). A new terminal is opened with
**+** or its leader key, and the change's windows with the key over their tabs; the terminal has no
new-window chord of its own.

`Ctrl+Space` is the whole app's, terminals included, so it never reaches a shell — nor, in the desktop app, a browser tab's page. An input method
may claim it first: on macOS the system offers it for **Select the previous input source** when
more than one input source is installed (turn it off in System Settings → Keyboard → Keyboard
Shortcuts → Input Sources), and on Linux fcitx5 and IBus commonly use it to switch the input
method. With either one holding the key, the mode never opens: rebind the trigger, or turn it off,
in the input method's own settings.

## Settings

The settings page edits the config file directly; [configuration](configuration.md) documents the
keys and the scopes. Its sections sit in a tree on the left:

- **Workspace**: **Contexts**, **Locations**, **Worktrees**, **Ideation** and **Environment**.
- **Appearance & Behavior**: **Appearance**, **Window** and **Notifications**.
- **Extensions**: one row per extension that declares settings, in the order they loaded.
- **Remote**: **Remote access** and **Devices**.

A filter above the tree narrows it by name. Every group starts open, and its `−`/`+` control
closes and opens it; while a filter is active the matching groups open, so a match is never hidden.
The group rows are selectable too: a pure group says there are no settings at that level, while
**Extensions** shows the enable/disable switches for the scope. The chosen section opens on the
right under its breadcrumb — `Appearance & Behavior › Window` — and the scope tabs live inside that
detail view: **Global** and one tab per workspace. The scope is sticky, so walking the tree never
changes it. Sections that belong to no workspace — **Appearance**, **Remote access**, **Devices** —
have no scope tabs, and **Workspace → Contexts** is workspace-only: it shows the workspace tabs and
**+ add a context**, and with **Global** selected it says that contexts are workspace-specific.

Four sections behave differently from the settings around them:

- **Appearance & Behavior → Appearance** (global scope): the five themes and the monospace font,
  applied as soon as they are chosen. Both belong to this device, not to the config file, so this
  section has no **Save**; see [Themes](#themes) and [Monospace font](#monospace-font).
- **Remote → Remote access** (global scope): **Enable remote access** and the listener's **Port**
  ride the draft and are written by **Save**. The Tailscale block publishes the listener to the
  tailnet — **Publish to Tailscale** / **Stop publishing** — shows the published URL, and says why
  it cannot publish (not installed, not connected, 443 already in use, or a 443 tree shared with
  another handler, in which case it spells out the manual `tailscale serve --https=443 off`). See
  [remote access](install.md#remote-access).
- **Remote → Devices** (global scope): create a short-lived, single-use **pairing code** — shown
  with its countdown — and list the paired devices with **Revoke**. No token is ever displayed. See
  [remote access](install.md#remote-access).
- **Workspace → Contexts** (workspace-only): a workspace's Name and Id, and ticking **Hosted on
  another server** drops that workspace's local settings and shows its **Remote address**,
  **Remote workspace** and **Device token** fields, a **Pair** control (a pairing code and a device
  name) that runs the pairing against that server and fills the token, and — once paired — a picker
  of the remote's workspaces. Changing the address or the remote workspace id while a token is
  stored warns that the stored token no longer applies, and **Save** drops it, so the new target
  has to be paired again. Unticking the box switches it back to local; **Remove this context**
  deletes it. See [workspaces](configuration.md#workspaces).

A remote workspace still appears in the scope tabs of the other scoped sections, but selecting it
shows a note that its settings live on the server that hosts it, rather than drawing local fields.

## Themes

![The themes in Settings → Appearance & Behavior → Appearance](../images/themes.png)

Corvi ships five dark themes, chosen in **Settings → Appearance & Behavior → Appearance**:

- **Dusk** (the default): the dusk sky behind frosted panels.
- **Ultramarine**: a solid ultramarine frame, a deep-navy page and translucent blue cards.
- **Raven Black**: pure black, with colour as solid blocks — the selection ultramarine, what wants
  you orange, and a change's state a filled chip.
- **Spaces**: every change lights the page with its own colour pair, derived from its id. Ideas and
  the changes overview keep Corvi's own pair — ultramarine and orange.
- **Classic**: Corvi before the redesign — graphite surfaces, one blue accent, and no sky, glass
  or glow.

In every theme the navigation column, the top bar and a change's strip of views are one frame of the
same material — glass in Dusk and Spaces, solid in the others — and the page sits in it with rounded
corners where the frame turns.

The choice is per device rather than part of `config.json`: it is kept in a browser cookie, so it
applies to this browser on this machine and survives a restart. Picking a theme applies it at once;
another tab that is already open keeps the theme it loaded with until it is reloaded.

A theme is a set of the design tokens in `packages/ui-corvi/src/app-root/styles.css`, and that file is the
only place a colour is written down. All five themes are dark (`color-scheme: dark`). A terminal's
well stays opaque in every theme, and the menus and find bar that float over it are opaque too, so
no backdrop blur runs behind a terminal. In Dusk the sky moves with the pointer, by at most 12 by 8
pixels; reduced motion — including switching that preference on mid-session — stops it. In Spaces,
switching changes glides from one pair to the next, while arriving at a change from a cold link
paints its colour instead of animating it.

## Monospace font

Terminals, the plan editor, diffs and identifiers share one monospace font. By default it is the
system's (SF Mono or Menlo on macOS). **Settings → Appearance & Behavior → Appearance → Monospace
font** puts an installed font in front of it: type the family name as the system lists it — Font
Book on macOS, `fc-list : family` on Linux; the info icon beside the field says the same. A name
that is not installed falls back to the default. Like the theme, the choice is kept in a cookie for
this device and applies at once; a terminal picks it up when it is next shown.

Programs in a terminal often print [Nerd Fonts](https://www.nerdfonts.com) icons — pi's footer,
prompts, file listings. Those are private-use characters no system font draws, so Corvi serves the
Nerd Fonts symbols font (`Symbols Nerd Font Mono`) after the text faces, whatever font is chosen.
`bun install` fetches it, pinned by version and checksum, into `apps/web/fonts` with its licences.
When that fetch failed (no network during install) the page works as before, the icons show as
boxes, and the Appearance section says so; `bun run fonts` then `bun run build:web` fixes it.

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

Every change page begins with a **title row**: the change's name, id and branch on the left, and
its state selector and **Actions** menu on the right — a finished change shows how it ended and,
when cancelled, **Reopen** instead of that menu. Renaming is the menu's **Rename change**
entry, which opens a field in place of the name. Under the title row is the change's **tab
row**: **+** for a new window, then the change's terminal windows with their status marks and its
[browser tabs](#browser-tabs), in one order you set by dragging.
A window you open takes the leading place in that group; background work — a script run, a
subagent — appears at its end.
In the desktop app the title row is the window's title bar — the part you drag the window by — and
the tab row under it is not part of that drag area.

Under the tab row is the terminal, and down the page's right edge the strip of the change's views:
**Plan**, **Workflow**, **Dashboard**, **Files** and any other view an extension contributes,
each its icon over its name. Clicking a view opens it in a panel beside the terminal, under a
header with its name; clicking it again, or the header's **×**, hides the panel. One view is open
at a time. Drag the edge between the terminal and the
panel to resize it, as you would the navigation column: the width is remembered, one for every
view, and the terminal always keeps some room. A view that needs the width — **Files**, whose
file list sits beside its diff — takes the whole page instead, the terminal hidden (its shells
keep running) until you click the view again or pick a window. It has no header: there is nothing to
maximize, and its button in the strip hides it. When the room beside the
navigation column is too narrow for a panel and a usable terminal side by side, every view takes
the whole page this way.

**Maximize**, beside the header's **×**, gives the open view the whole page and hides the terminal the
same way; **Restore** puts it back beside the terminal. The views you open next are maximized too,
until you restore or hide one. Picking a window or a browser tab, or opening one, restores the view
beside it. A change with no terminal window and no browser tab has nothing to put beside a view, so
the open view has the whole page, and with none open the one you last had open shows (the plan, if
there was none). It cannot be hidden until the change has a terminal or a web page to show.

Views lay themselves out for the panel's width rather
than the window's.

The **Plan** view is
`PLAN.md` as Markdown source filling the panel — the markup stays visible, in a monospace face,
colored as an editor colors it. Tab indents in the editor (Escape, then Tab, moves focus on
instead). The text follows the file when it changes outside Corvi — an agent or an IDE editing
it — and when edits are in flight it asks before either version goes away. How far into the plan
you were is remembered as you move around, within the running app. The dashboard is one list
of cards at every panel width: the notes first, at the top, then the status cards, scrolling inside
the panel. A wrapped tab row, a notice or an error banner takes its height from the cards rather
than pushing them past the window. The **Workflow** view puts its
steps and inspector under the canvas when the panel is narrow. Status cards load independently, so one slow integration does not block the whole page.
The dashboard's **Subagents** card lists the change's subagent sessions, attached or not: each row
says whether its window is live and how busy it is, and carries the one action it
needs — **Open** a closed one, **Close** a live one, **Continue** an interrupted turn. Open brings
the recreated window to the front and takes you to the terminal page, where the subagent is an
ordinary window of the change. A change with no subagents has no card. Returning to a view can
show cached data while it refreshes.

When the workspace a page shows is unavailable, one banner row sits above the content naming it
and its reason, with **Retry now** and **Local settings**. Below it the retained data stays
readable and read-only, under that banner: the overview cards and the change header carry the
stale marker, and everything else — documents, cards, windows and the subagent card — keeps its last
known state without a marker of its own. Nothing is emptied. A draft typed before the connection
was lost is held (the plan and notes editors become read-only), and recovery does not itself save
it: resuming the edit, or an explicit save, follows the normal save policy. The change's phase
selector and the action menus are held back until it recovers.

The title row's **Actions** menu is the change's and the window's at once: **Harnesses…** opens
the change's shell-pane and subagent harness-profile choices; the change's endings
first, then the [scripts and the prompts](configuration.md#scripts-and-prompts) — a script for
the window you are on runs only in a plain shell, a prompt for it only into an agent, and one that
does not fit the window you are looking at is shown disabled, saying why; those that start or find
their own window run from anywhere — and the terminal cheat sheet. Each script and
prompt is a file on disk, made and edited in the
[Configuration view](configuration.md#the-configuration-view); a checkout's own are in the
change's **Files** tab.

The overview and navigation show facts such as active pipelines, active terminal processes, and
review threads waiting on you. Colored indicators summarize status; the change's lifecycle state
is a separate choice, not inferred from those tools.

## Browser tabs

A change can keep web pages beside its terminals: its dev server, the pull request, a dashboard.
Each is a **browser tab** in the tab row, among the windows, with a globe in place of the state
mark. Picking one shows the page where the terminal was, under a toolbar — back, forward, reload,
the address, and **open in your browser** — and picking a window gives the terminal back, whether
from the row, the navigation column or a notification. A view
panel beside it works the same as beside a terminal, and a full-page view hides it the same way.

**+** opens one: choose **Web page** (`3` with the keys showing) and type the address. A bare host is
completed — `localhost:3000` opens `http://localhost:3000`, `example.com` opens
`https://example.com` — and only `http` and `https` pages open. An agent opens one with its
`browser` tool or `corvi browser open <url>` ([agent tools](install.md#agent-tools)); that tab lands
at the row's end and leaves what you are looking at alone. A tab's right-click menu renames it (empty
goes back to the page's own title) or closes it.

Windows and browser tabs share one order: drag either kind past the other, as you drag windows among
themselves. A browser tab keeps its place after the window before it — before the first window when
it leads the row — so it stays beside that window as windows open, move or are renamed. One after
the last window is at the row's end, where new tabs open, and a window opened later comes before it.
When the window a tab follows closes, the tab moves to the row's end. **Select terminal** lists
them in the same order.

The tabs belong to the change, kept in its directory (`browser-tabs.json`): every device that opens
the change sees the same ones, a restart keeps them, and they follow the page as you navigate — the
address and title it was last at. Which tab is showing is the page's own, remembered while the app
runs, as the open view is. A tab you have looked at stays loaded while you switch away, so coming
back finds the page as you left it; one you have not opened loads nothing until you, or an agent's
read (below), open it.

In the desktop app a tab is a browser of its own: any site loads, and sign-ins persist, in a
profile shared by every change's tabs and kept apart from Corvi itself — and from your own browser,
whose sign-ins it cannot see: sign in once in a tab and it stays signed in. It introduces itself to
sites as Chrome, so sign-in pages that turn away embedded browsers let it in. A passkey on your
phone is not offered: the QR code Chrome shows to sign in with your phone — Microsoft's after the
password, for one — is part of Chrome itself, not of the browser engine a tab runs on, so a tab
cannot show it. Choose the site's other way to sign in
instead: for a Microsoft account, **Sign in another way**, then approve the request in Microsoft
Authenticator or type its code. The tab keeps the sign-in like any other. The page gets no permission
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

## Feedback

Below Leftovers in the workspace section sits **Feedback** (`/feedback`), a built-in page always
present for every workspace. It records issues, improvements and ideas — whether the fix belongs in
a repository, a tool, the process, a harness or Corvi itself — so they can be triaged later.

A new entry is written in the **New feedback** dialog, opened from the feedback icon in the
column's bottom row — which keeps the screen you are on — or from **New** at the top right of the
page's list. Only a short description is required; kind (defaulting to `idea` for people and
`issue` for agents), Markdown details/examples, comma-separated tags, an optional change, the
repositories and screenshots (via paste, drag-and-drop or file picker) are optional. Opened from the
sidebar while a change is on screen, the dialog starts with that change picked. **Add** (or
`Ctrl+Enter`) saves the entry; **Cancel** (or `Escape`) discards it.

Under the repositories, in the dialog and in an entry's detail panel, **Recent** offers the five
this workspace's changes used last: a click adds one, as a new worktree on the new change's own
branch, and one already added shows a ✓. **Edit…** opens the same repository editor as the
new-change wizard, with up to eight recent ones (`Alt+1`–`8` adds one) and every other directory.
There each repository says where a change made from the entry checks it out (a new worktree or the
checkout in place) and which branch it uses, starts from and merges into, and can be removed.
Picking a change fills them in from its repositories — each as a new worktree on the new change's
own branch, keeping what it starts from and merges into — until you edit them yourself.

The page's list shows the selected workspace's entries newest first, filtered to `open` by default,
with a search box (text anywhere in the id, description, details, tags or comments, case ignored),
filters for status (`open`, `done`, `dismissed`, `all`), kind, tag and source (`agent` or `user`),
and a checkbox that keeps only the entries marked for automated pickup. The list scrolls inside its
card, so the filters and the detail panel stay in view.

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

The page's second tab, **Orchestrator**, is the agent that picks them up. **Start** runs its harness
profile (the tab's **Harness profile**, the workspace's default user profile unless one is chosen) in
a pane of its own, which belongs to the workspace rather than to a change. Start does not send the
agent anything: once its harness is ready, **Submit prompt** types the orchestrator's instructions
into the pane and sends them (press it again after clearing the session). **Stop** ends it, and the
changes it started keep running. The orchestrator reads the
queue of marked entries, oldest first, and for each one it starts: the entry becomes a change (as
**Convert to change** makes it), the change gets the entry's workflow, and an agent is started in it
on the "Follow the workflow" prompt, with the change's own harness profile. Before it starts
anything, the orchestrator merges the queued entries that report the same thing into one (and open
entries that duplicate a queued one into that one), so each becomes one change. It decides the
order, holds back entries that would edit the same code (saying why in a comment on the entry), and
runs a large refactor alone.

At most `orchestratorMaxActive` changes (3 unless set, see
[configuration](configuration.md#workflow-templates-and-workflow-steps)) have an agent working at once,
counting a change of the workspace whose agent you started yourself while it works (the tab lists it
as `yours`), and, when `orchestratorMaxOpen` is set, at most that many are open, working or waiting; the server
refuses a start beyond either. A change whose agent waits — for an answer, a permission, at a
workflow halt, or with its work finished — holds no working slot, so the next entry can start, but
only after a cooldown (`orchestratorCooldownSeconds`, 60 unless set): an answer you type straight
away finds the slot still the change's own. For a minute after the server starts, an agent it has
not heard from yet counts as working: a restart forgets what the agents last said, and one in the
middle of a turn says so again within that minute. The tab shows the count (`1 of 3 working · 4 of 5 open ·
2 queued`, the open part only when capped) and the changes the orchestrator started with their
state (`cooling down` while a slot is held only by the cooldown); selecting one opens it. The row
above lets you change the caps, the cooldown and the harness profile for this workspace; an empty
field inherits the global setting. The orchestrator does not reach into a running change: a change that
waits is yours to answer. Its own agent is not counted by
[Power down when done](terminals.md#power-down-when-done); the agents it started are.

The orchestrator's tools are its own: `orchestrator` (`queue`, `status`, `start`, `await`), the
workspace's `feedback`, and `change` to list and show. They are on the command line as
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

Below Questions sits **Events** (`/events`): what happened in the workspace, newest first, under the
day it happened on. An agent started working, is done or needs your input; a subagent was created or
replied; a terminal opened or ended; a script ended; a change was created, moved to another phase,
completed, cancelled or reopened; a workflow arrived at a step or halted; questions were asked or
answered; feedback was written or became a change; and Corvi itself started, which every workspace
shows. Filter by group (Agents, Terminals, Changes and so on) and by change. Clicking an event opens the terminal it is about, or its
change once that terminal is gone. The page follows the log while it is open. An agent goes by its
session's name when it has one, as on its tab, and a terminal you closed reads "was closed", whatever
code its shell left with. One that ended by itself keeps its exit code, also when you close its window
afterwards, and "was stopped" is one that a signal from outside Corvi ended.

The server records the events itself, also while no page is open. They are files on its machine,
one line of JSON per event and one file per day: `~/.local/state/corvi/events/<day>.jsonl` (the day
is in UTC), readable only by you, since an event can quote an agent's last message. A day is kept for
30 days. A remote workspace's events are kept by, and read from, its own server. An agent that reports
its status only through the terminal's own escape sequence, not through `corvi status`, has no events
of its own.

`corvi events list` prints the same: in a change's terminal that change's events, in an
orchestrator's its workspace's, and elsewhere everything. `--everything` lifts that limit, `--change`
names another change, `--kind` (repeatable) and `--limit` narrow it, and `--json` prints the events as
data.

Which events also notify you is a setting: see [notifications](terminals.md#attention-notifications).

## Desktop and browser

The desktop application uses the same page as a browser, with native window controls,
notifications, dialogs, and external-link handling. The change's title row is its draggable area,
and the top of the navigation column — the brand row — is dragged the same way. Interactive
controls in both stay clickable. On macOS the traffic lights occupy reserved space at the top of
the column, and the brand row begins to their right. Renaming a change belongs in that change's
title row, not in the window's general title area.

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

## Checking the interface

The screenshot commands, each for its own question.

```sh
bunx playwright install chromium
bun run screens                   # against the branch point with main
bun run screens --against <ref>   # against main, origin/main, a sha, HEAD~1
bun run screens --only dashboard  # one surface, while iterating
bun run screens --check           # does every surface still arrive? this checkout only, as CI runs it
bun run sandbox:server            # an isolated instance with one change; prints its URL
bun run sandbox:server --agents working,done,input  # and a window per agent state
bun run sandbox:server --seed docs  # and the default workspace holding docs/'s files
bun run sandbox:server --json     # for a script: one line on stdout, {"url":"…","root":"…"}
bun run sandbox:server --stop <root>  # end it, from anywhere
bun run shot                      # the same surfaces on a running instance
bun run shot settings --click '.settings-tree .node:text-is("Ideation")'  # one, in a state
bun run shot:fake <route> --click <selector>  # one surface against the page tests' fake
bun run shot:manual               # retake this manual's pictures
bun run app:permissions
bun run app:run
bun run app:drive
bun run app:drive --shot --notify
bun run app:sandbox 4090 --open
```

`bun run screens` is the comparison: it renders every surface twice — once from this checkout, once
from the page bundle built out of an earlier revision — and writes `before/`, `after/`, `diff/` and
a gallery page under `shots/screens/`. Use it to see what an interface change moved. It compares
against the branch point with `main` (`git merge-base HEAD main`) by default, so the difference is
this branch's rather than whatever landed on `main` since; `--against <ref>` names any revision. It
builds both page bundles itself and serves what it built, so it never reads a stale
`apps/web/dist`, and it holds a lock while it runs: one run at a time, and a second run stops and
says who holds it. `--fail-on-diff` makes any difference non-zero, for a pre-release check.

`bun run screens --check` asks only whether every surface still arrives, on this checkout: the same
fixture and walk, with no earlier revision, comparison or gallery, in about a minute. It fails naming
the surface and what it waited for, when a change to the interface moved what the catalog
(`scripts/screens/screen-catalog.ts`) waits for or needs a file the fixture (`scripts/screens/screens.ts`)
does not hold. The browser tests run it, so such a change fails its own checks. It works in a temp
directory, beside any other run.

`bun run shot` is the walk of a running instance, for when you are looking at a dev server and
want its pages as pictures. It reads `CORVI_URL` (default `http://127.0.0.1:4000`), starts no
server, gives it no build and stubs nothing, and writes `shots/live/NN-<surface>.png` — so the
pictures are the instance's own data, including what a machine without `az` or `gh` shows. It
walks the same list of surfaces as `screens`, plus the one only a running instance has: a
change's terminal page (typed into its own shell, which it opens when the change has none). The
change pages need a change on the instance — seed an isolated one — and are skipped, and named in
the output, when there is none. A brand-new instance is a normal target: a surface whose setup
needs content it does not have (a script or prompt file to edit, an uncommitted change to review) is
skipped with the reason, and the rest are still pictures. A surface that does not arrive is
reported and fails the command. Words on the command line choose surfaces by part of their name (`bun run shot feedback settings`;
a word that matches nothing is refused with the list of names), and `--click <selector>`, repeated,
clicks the one chosen surface into a state after its own setup — a tab, a settings section — before
it is captured; a single word that is a whole name (`settings`) picks that one among longer
matches. A chosen change page on an instance with no started change, or a click that cannot be made,
fails the command (the click with a `-failed.png`), and the other chosen surfaces are still
captured: both were asked for by name. A filtered run still clears
`shots/live`, and leaves the check for pages without a catalog entry to the full walk.
`shot` holds `shots/live.lock` while it runs, so two shots cannot
race; it does not conflict with a `screens` run, which owns its own fixture, output and lock.
A server serves the page bundle it was given, so after an edit its pages are still the old ones.
`shot` compares what the instance serves with what the sources of its own checkout make, and says so when they
differ, before the walk and as a `stale-bundle` note in the report. The pictures are still taken.

`bun run sandbox:server` is the instance to point `shot` at. It makes a fresh root under the test
temp base (`--root <dir>` names one it never removes, and that starts again as it was left), builds this checkout's page bundle into it,
and starts the server with every path it writes inside that root — the variables the server tests
use (`serverEnv` in `packages/test-support/src/node/server.ts`), so nothing reaches your own
changes, configuration, state or agents' settings. Unless `--empty`, it seeds one change, `sandbox`,
out of Ideation over a scratch repository, so `shot`'s change pages have something to show.
`--agents <state,…>` also opens a window on that change for each state named — `working`, `done`
(its turn is finished) or `input` (it needs you) — and reports it as an agent's would be, so
`shot change-terminal` shows the tabs in those states. The windows hold plain shells, and the states
stay until the sandbox stops (`working` for a day at most). `--seed <dir>` copies a folder's files
into the default workspace before the server starts, so a configuration surface has files to show
(`--seed docs` gives it Corvi's own principles and decisions, for `shot configuration-principles-editor`). The sidebar draws one icon per change, for the most pressing state:
name one state to see its icon there. It
prints the URL (an OS-picked port, or `--port <n>`), the `shot` command to run and the `rebuild:`
command that gives it the page as you have edited it since, with no restart (an edit to the server needs one), stays in the
foreground, and on Ctrl+C stops the server and its terminal host and removes the root (`--keep`
leaves it). One started in the background is stopped the same way from elsewhere with
`bun run sandbox:server --stop <root>`, the root it printed: it signals the process the sandbox
recorded in `<root>/sandbox.pid`, after checking that the process is still that sandbox (the record holds its start time too, so a pid another process has since been given is left alone), and returns once
the cleanup is done. A sandbox stopped that way exits 0, and one ended with Ctrl+C exits 130. For a script, `--json`
prints one line on stdout once the sandbox is up and seeded, `{"url":"…","root":"…"}`, and everything else on stderr; in a
log that holds both, it is the line that starts with `{"url"`. Ctrl+C during `shot` or `shot:fake` cleans up as well.

`bun run shot:fake <route>` is the quick look at one surface while iterating, with no instance
running and no change in any state: it builds the ui-corvi test page and serves it from the fake
API the page tests use (a fresh install with one change, `demo`), opens the route, clicks each
`--click <selector>` in order, with `--context <selector>` (a right-click, for a context menu) and
`--check <selector>` (a checkbox ticked) among them where given, and writes one PNG — the open dialog when there is one, otherwise
the viewport, or `--element <selector>`. `--answers <file>` adds what the surface needs on top of
the fake's defaults: a `.json` map of GET path to body, or a `.ts` module whose default export is
the fake's overrides (`FakeOverrides` in `packages/ui-corvi/test/page/server.ts`). A request the
fake had no answer for is named on stderr. `--theme <id>` (`dusk`, `ultramarine`, `raven`, `spaces`,
`classic`) captures it in another theme than the default. `--viewport <W>x<H>` and `--out <file>` (default
`shots/fake/`) round it out. It is stub data with the page tests' stub terminal and fallback fonts:
a picture of a component, not of the app.

`bun run shot:manual` retakes the pictures in this manual (`docs/images/`). Run it when a change to
the interface makes them wrong, and look at them before you commit them. It starts a sandbox of its
own, gives it two ideas and one change with example names, captures four surfaces, and stops the
sandbox. The GitHub and Azure DevOps extensions are off, because their cards fail without a login, and
the terminal has a plain prompt instead of yours. `--out <dir>` writes the pictures somewhere else. When a
surface does not arrive, the command fails and names it, and the old pictures stay as they were. The
browser tests run it, so a change that breaks it fails its own checks.

No command keeps a baseline, and no picture gates a merge: a person reads them and decides. What CI
checks (`screens --check`) is that each surface arrives, not how it looks. They
drive the page in a browser, so none captures the native macOS title bar — that needs the app
on macOS. Chromium because that is the engine the app renders in: its window is Electron, and
Electron is Chromium.

**Never test against the installed app.** Use isolated data and an explicitly owned development
server. A desktop sandbox must have its own identity; copying an installed bundle while retaining
its application identifier can address the wrong running app. Check each tool's target before
using it. Native window/notification behavior still needs platform-specific verification.

For automated suite setup and cleanup, follow the [testing guide](../guides/testing.md).
