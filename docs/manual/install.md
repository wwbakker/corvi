# Installing and running

## Requirements

Corvi is built on your computer, from this repository. It runs on Apple silicon Macs with macOS 15 or newer, on Linux
x64 and arm64 with glibc 2.27 or newer, and on Windows 10/11 x64. An x64 processor has to be an Intel Haswell (2013), an
AMD Zen (2017) or newer. Intel Macs are not supported.

To build it:

- Git, and [Bun](https://bun.sh) 1.5 or newer.
- Clang 19 or newer: on macOS `xcode-select --install`, on Linux the package `clang`, and on Windows Clang with `lld-link`,
  the MSVC Build Tools and the Windows SDK.
- On Linux also `pkg-config`, the development files of Wayland, XCB, xkbcommon, FreeType, HarfBuzz, Fontconfig and
  libcurl, and `bwrap` and `unzip` when wgpu-native is not installed. The installer names what is missing.
- On Windows, the Visual Studio Build Tools with the **Desktop development with C++** workload (MSVC and the Windows
  SDK), and Clang with `lld-link` on `PATH`. See [the Windows guide](../../windows-guide.md) for the steps.

Its compiler, [Blood](https://github.com/anomalyco/blood), is downloaded when the version that Corvi needs is not installed.

To use it:

- On Linux a desktop with a Vulkan driver, and `wl-clipboard` or `xclip` to paste pictures.
- `gh` and `az` for the GitHub and Azure DevOps integrations you use. Jira needs no program; configure its site, account and
  token in Corvi.
- For agents in Corvi's terminals: pi 1.5 or later (its MCP support carries Corvi's tools; an older
  pi gets a pointer to the command line instead), opencode, Claude Code, or the Antigravity CLI
  (`agy` 1.5 or later).

## The app

```sh
bun run app:install
bun run app:uninstall
```

The first build takes some minutes, a later one less. When something of it fails, what was installed stays as it was. On macOS
the installer makes `~/Applications/Corvi.app`. On Windows it makes `%LOCALAPPDATA%\corvi\app` with the programs and
`%LOCALAPPDATA%\corvi\bin\corvi.cmd`, which is the launcher and the command line. On Linux it makes:

| Where | What |
| --- | --- |
| `~/.local/share/corvi/app` | Corvi's programs |
| `~/.local/bin/corvi` | The launcher, which is [the command line](#the-command-line) too |
| `~/.local/share/applications/corvi.desktop` | The entry in your desktop's menu |
| `~/.local/share/icons/hicolor/` | Its icon, for which `rsvg-convert` is needed |

The app starts its own server on a free port and stops it when you exit. Closing the window leaves both in
[the tray](interface.md#the-icon-in-the-tray), when your desktop has one. Your terminals and agents go on after an exit too, and are
there when you open it again. A server that crashes is started again.

An installed Corvi runs by itself, but [updates](#updates) itself from the repository that it was installed from: leave
that where it is, or install again after moving it. On macOS, `app:install` quits an app that
runs and opens the new one. On Linux one that runs goes on, and the next start makes it the new one, on the page that you were on. With
unsaved edits, an open dialog, or an idea or feedback that you began, the window comes to the front as it was, and the
start after that is the new one. The terminal host is left running, so your shells survive it.

The app takes its environment from your login shell, so it finds the tools and variables that you have there. If an integration
works in a terminal but not in the app, look at what that shell sets.

What Corvi writes about itself is in `~/Library/Logs/corvi.log` on macOS and `~/.local/state/corvi/log` on Linux and
`%LOCALAPPDATA%\corvi\state\log` on Windows: errors, and a line for each request that may have changed something. Above 20 MB
its oldest lines are removed. `CORVI_SERVER_LOG` puts it in another file. Uninstalling leaves the log, your changes and your settings.

### Without installing it

```sh
bun run app:run                                 # with a server of its own, on your own changes and settings
bun run app:run --server http://127.0.0.1:43117 # a window on the Corvi that runs there
bun run app:try                                 # with a server and files of its own, to try things beside the Corvi you use
bun run app:try --drawn                         # the same without a server: made-up work, with something on every page
```

A terminal can be open [in several windows](terminals.md#sessions-and-attachment) at once.

### What the window does not do

These wait for [Blood's UI library](../principles/decisions/library-gaps-wait-for-blood.decision.md):

- Dropping a file on a terminal does nothing. Copy and paste it, or type the path.
- On Linux, Chinese, Japanese and Korean show as boxes.
- On Linux, an emoji font of outlines (COLRv1), such as Fedora's, leaves some emoji blank: in a terminal flags, keycaps and
  symbols such as `❤️` and `⚠️`, and elsewhere all of them. With Noto Color Emoji as pictures (`NotoColorEmoji.ttf`) in its
  place they show.
- Screen readers do not see it on Linux, and input methods do not work under Wayland.

Emoji in a terminal on Linux have their colours when a font with pictures of them is installed, such as Noto Color Emoji. Without
one, or with a version that has them as outlines (COLRv1), Corvi draws most of them itself, in one colour. A font that you install
counts from the next time the window opens.

## Remote access

Corvi is local by default: the server binds loopback and only this machine can open it. Remote
access adds a second **loopback** listener that `tailscale serve` publishes on your tailnet, so a
client on another machine — another Corvi, or [the Android app](#on-an-android-phone) — reaches this
server. It never binds a network interface, and nothing is reachable without a paired device's
token.

Prerequisites: [Tailscale](https://tailscale.com) installed and logged in on this machine, with a
tailnet DNS name. Tailscale issues the TLS certificate. Then, in Settings:

1. **Remote → Remote access** → **Enable remote access**, set the **Port** (the loopback port
   the external listener binds, default `4110`; `tailscale serve` publishes that port at https
   443), and **Save**. The section reports whether the listener actually bound.
2. **Publish to Tailscale.** Corvi runs `tailscale serve --bg <port>` and shows the published
   `https://<machine>.<tailnet>.ts.net` link. **Stop publishing** removes only Corvi's own mapping
   and never resets the machine's serve configuration. If 443 already serves something else Corvi
   refuses with the reason; if 443 is *shared* with another handler it says so and leaves the
   manual `tailscale serve --https=443 off` to you, because it will not clear a tree it shares.
   The manual command is the fallback for all of this.
3. **Remote → Devices** → **Create a pairing code**. It is short-lived (five minutes) and
   single-use; copy it to the other machine.
4. On the other machine, add a remote workspace to its Corvi: **Settings → Workspace → Contexts**, then **Hosted on
   another server**, with the published address, and **Pair** with the code. Or use the
   [workspaces](configuration.md#workspaces) file format.

That Corvi then shows this server's work beside its own: these terminals, changes, integrations and commands run *here*.

Manage paired devices under Settings → Remote → Devices: the list shows each device's name, when
it paired and last authenticated, and **Revoke**. Revoking ends that device's access at once, closes
the terminals it has open, and invalidates any outstanding pairing code. A device token grants full
access as you, so revoke a lost device promptly.

### On an Android phone

The Android app shows your workspaces with their open [projects](interface.md#projects) and the changes in progress, lets you use
and open their terminals, answers agents' questions, makes new changes, and notifies you when an agent needs you. It is not
in a store: your computer builds it from Corvi's source. That needs a JDK, `zip` and the Android SDK with its NDK. `bun apps/android/src/build.ts --check`, in Corvi's folder, names what is missing.

**The first install** goes over USB. Turn on USB debugging in the phone's developer options, connect it, and
choose **Install on connected phone** in the [update dialog](#updates). The dialog shows this only on a
computer that can build the app. Without the installed app, run `bun install` and
`bun apps/android/src/build.ts --install`.

The phone needs Tailscale, signed in to the same tailnet. Open the app, enter the published address and a
pairing code from the steps above, and connect. The phone then stands in the device list like any other,
and is revoked there. **Disconnect**, in the settings of the app, only makes the phone forget the computer: revoke it in the
list as well.

A terminal is live on one screen at a time, as between two computers: opening it on the phone takes it from
the desktop and gives it the phone's size, and either side can take it back. Tap a terminal for the
keyboard, drag to scroll, and pinch to change the text size.

**Updates.** Once a device is paired, updating Corvi builds the Android app too. After Corvi restarts, the
phone notifies you of the new version and shows it above the list of projects: tap **Update**. The first time,
Android asks you to allow installs from Corvi, and to confirm the update; later it mostly asks nothing. The
app closes while Android replaces it, and a notification brings you back. You stay paired. When the app
cannot be built, the rest of Corvi is updated all the same, and the phone keeps the version it has.

Every checkout on this computer signs the app with one key, in `~/.local/share/corvi/android`. Android
refuses an update signed with another key, as one from another computer is: uninstall the app, install the new
one over USB, and pair again.

Google is going to require that the developer of an app is registered, also outside its store: in some
countries now, and elsewhere from 2027. Android may then refuse these updates on the phone. An install over USB
keeps working.

**Notifications.** After pairing, the app asks to send notifications and to run in the background: allow
both, or Android holds notifications back while the phone sleeps. They come straight from your computer
over Tailscale, so both must be on; what you missed while the phone had no connection follows when it is
back. Android shows a silent "Connected to Corvi" as long as the app waits for them; you can hide that one
in Android's settings for the app, under Notifications. Settings → Notifications on the computer says
[what notifies](terminals.md#attention-notifications), and the phone follows it. A tap opens the change
it is about, or the page of its project, with the terminal one tap further, so that it stays on the
computer until you open it. Android shows several as one group: a tap on that opens the list of projects,
and they all stay until you open or dismiss them. The phone stays silent while you use Corvi on the
computer, and starts two minutes after you last did. Turn them off for this phone in its settings, behind the button at the
top right. A yellow dot on that button says that Android holds notifications back.

**Projects.** The first screen is the tree of the window: each workspace, its projects, and under those their changes, with the
same icons and marks. The arrow with its icon folds a workspace, a project or **Projectless**, which the phone remembers, and what is folded
says how much waits for you in it. What has nothing under it has no arrow. A tap on a project opens its page, with
its terminals and **New terminal**. Closing a project and opening it again is done on a computer, and so is approving a prompt or
script that [runs by itself](interface.md#schedules): the phone only tells you.

**New change.** **+** on a workspace starts one in the project you used last there, and **New change** on the page of a project one in
that. Give it a title, say what should change, and choose another project if you want, the repositories and a workflow. The list
holds the repositories you used lately; add another on the computer. With a workflow, an agent starts on it at once, unless you turn that off.

**Voice.** Tap **mic** below a terminal, or **Speak** at a text field, and talk: the words appear as you
speak. **Done** puts the text at the cursor; in a terminal you press Enter yourself. Your computer turns the
speech into text, and nothing is sent anywhere else.

Set that up once. The first time you tap **mic**, the app offers **Set it up**, with a model for English. On the computer,
**Settings → Remote → Voice** does the same and lets you choose the model: a larger one makes fewer mistakes and is slower,
and one for every language hears which language you speak. The computer builds a small program, for which it needs CMake and
Clang, and downloads the model. That takes some minutes and goes on when you close the app or the page. Quitting Corvi
cuts it off: start it again afterwards.

`bun run voice:setup`, in Corvi's folder on the computer, does it from a terminal. `--model <name>` takes any of
[Whisper's models](https://huggingface.co/ggerganov/whisper.cpp), and `--model <file>.bin` one that you have.

If another Corvi shows this machine's workspace as **Unavailable**, the reason it prints names the
step that went wrong — nothing published, nothing listening behind it, asleep, or a token refused.
[What the reason means](configuration.md#what-the-reason-means) is the checklist.

## The command line

`corvi` controls the Corvi that runs. On Linux `corvi start` opens the window.

```sh
corvi change list
corvi change create PROJ-2 --title "A new idea"
corvi change repository list --change PROJ-1
corvi change show --change PROJ-1
corvi change start --change PROJ-1
corvi script list --change PROJ-1
corvi script run test --change PROJ-1
corvi prompt run review --change PROJ-1
```

Every command takes `--json` and then prints one JSON value on success or a JSON error envelope
on failure. The exit code says what happened without reading the text: `0` success, `1` failure,
`2` usage (also with no server running), `3` no server answered (or none owned the change), `4` the server refused the request,
`5` an await ended because a window was lost, a turn was interrupted or failed, or checks cannot become green by waiting, `6` an
await waited its whole `--wait-seconds` with nothing settled — it lists how each subagent or pull request stands; await again.

`corvi change list` and `corvi feedback list` give what is still open, newest first: changes that are not inactive, completed or
cancelled, and open entries, with those whose change is inactive. `--all` gives the others too, `--limit <n>` only the first `n`, and `--state`,
`--project` and `--workspace` (changes) or `--project`, `--status`, `--kind`, `--tag`, `--source` and `--search` (feedback) narrow
the list. A list that left something out says so in its last line, with the flag that gives it. With `--json` that
line goes to stderr, and the value has only what is listed: a script that wants the finished ones too passes `--all`.
The tools for agents do the same. The changes and the feedback of a closed project are in no list, and `--project`
refuses a closed one.

A flag that takes a list, which the help shows with `…` behind it, can be there more than once: `--tags ui --tags git`. Of any other the
last one counts.

`--change` defaults to `CORVI_CHANGE_ID` — which the app sets in every pane of a change's
session — and then to the nearest `change.json` at or above the working directory.

`corvi change create <id> --title <title> [--branch <name>] [--workspace <id>] [--workflow <template>]`
makes a change, with the title required; `--workspace` picks the workspace whose
changes root the recipe's `PLAN.md` path names, and `--workflow` the workflow template it starts on
(`""` for none; without it, the `defaultWorkflow` setting's). Its response prints the next steps: write the change's
`PLAN.md`, add repositories, then build it. Every `corvi` command in that
recipe carries
`--change <id>`, because the creating session usually belongs to a different change. `corvi change
repository` gives a change its checkouts: `repository list` shows them and the names `remove`
takes; `add <path>` takes `--location new|original`, `--kind worktree|clone` (with `new`; a worktree
without it), `--branch change|current|existing` (an
`existing` branch needs `--branch-name <name>`, and a name goes only with `existing`), `--base`,
`--target`, `--merge pull-request|local` ([how its work lands](changes.md#repositories-and-checkouts)) and `--force`, and re-sets a path already listed; `remove <name> [--force]` drops one.
`--location new` cannot go with `--branch current`, since a new worktree cannot take the branch a source
checkout has checked out.

Each group prints its own usage: bare `corvi change`, `corvi script`, `corvi prompt` or `corvi subagent`.

The CLI talks to the running server, so with the app closed a control command fails loudly rather
than editing files behind the server's back. It finds the server through `CORVI_URL`, then the
record the server writes at startup (`$XDG_STATE_HOME/corvi/corvi-app-<port>.json`), then
`http://127.0.0.1:4000`. An explicit `--server` or `CORVI_URL` that
answers wins outright. With none named, or no Corvi there any more, the server that owns the change is used. A server that is
there but slow to answer, named (5 seconds) or by its record (2 seconds), is an error that you can try again: another server
is only used in place of a recorded one when it owns the change. The answer is
ambiguous (`CORVI_URL` names one) only when several servers answer and none or more than one owns
it. An await that loses its server looks for it the same way, so it goes on when the app restarts on
another port; it moves only to the one server that owns the change (for `orchestrator await`, which
names no change, the only one that answers besides the 4000 default, and none while a recorded one is slow), and never away from an explicit
address that answered.

Inside Corvi's own terminals the command is always there, unless your shell's startup replaces `PATH` outright. Elsewhere it is `~/.local/bin/corvi` on Linux, `%LOCALAPPDATA%\corvi\bin\corvi.cmd` on Windows, and on macOS
`~/Applications/Corvi.app/Contents/Resources/programs/corvi`, which is not put on your `PATH`.

## Agent tools

An agent running in a Corvi terminal (pi, opencode, Claude Code or agy) has the change's operations as
tools, served by `corvi mcp`, an MCP server over stdio. They are the command line's operations with the
same checks, each tool with an `operation` field:

- `change`: the change's record and repositories, and the [review threads](integrations.md#review-comments) that wait on its
  pull requests (`review-threads`).
- `workflow`: reading and following the change's workflow, and editing it
  ([workflows](changes.md#workflows)).
- `subagent`: delegating to [subagents](subagents.md). Not offered in a pane of a change whose workflow
  said `subagents: harness` or `none` when the pane opened ([workflows](changes.md#subagents)).
- `checks`: [waiting for the checks](integrations.md#waiting-for-checks) of the change's pull requests on GitHub.
- `script`: list the change's scripts and run one.
- `prompt`: list the change's prompts and send one.
- `terminal`: the change's terminal windows, to read — `list` them, and `screen` for what one shows as
  text ([reading a pane](terminals.md#reading-a-pane-as-text)). It types nothing. Also
  `corvi terminal <list|screen>` on the command line.
- `setup`: the script, prompt, subagent and harness profile files, the workflow template and workflow step
  files, the harnesses and the workspaces.
- `feedback`: create, list, inspect, update, comment on, set status (with an optional `note` saying
  why), merge, delete and convert workspace feedback entries (also on the command line as
  `corvi feedback <create|list|get|update|comment|set-status|merge|delete|convert>`). An entry can
  [wait for](interface.md#entries-that-wait) other entries and changes (`waitsFor`, `--waits-for`).
  It is for a [project](interface.md#feedback) (`project`, `--project`), which is that of the pane or the change when it is not named.
  Requires a change context (`CORVI_CHANGE_ID`, `--change` or a `change.json`); context metadata
  (workspace, machine, change, repositories, harness, agent, session) is filled in by the server,
  and local image paths are copied into the entry.
- `project`: the workspace's [projects](interface.md#projects): `list` them, `show` one for its folder and
  repositories, with where each is on this computer, and `create` one, and `schedule.list` and `schedule.run` for its
  [schedules](interface.md#schedules). Its files are read and written as files. Also
  `corvi project <list|show|create>` and `corvi project schedule <list|run>` on the command line; `corvi change create --project <id>` makes a
  change in one.
- `inbox`: the questions for you, only in a pane of a change whose workflow said `questions: corvi` when
  the pane opened ([workflows](changes.md#questions)). `ask` posts one to four questions, each with a
  `header` of at most 12 characters, two to four `options` and `recommended: true` on exactly one, and
  returns at once: the agent works on with its recommendations. `wait: true` marks one it must stop for.
  `read` returns the answers that differ from what the agent was working on, and for a
  question it waits for the answer you gave, also one that confirms. `questions` lists them all, and
  `withdraw` takes one back. `read` also returns the [review threads](integrations.md#review-comments) you sent to that agent, and then the
  text of each is marked as written by others. While something is unread, every other tool result says so. On the
  command line the questions are JSON: `corvi inbox ask --from <file>`, or on stdin.

The panes of a [project](interface.md#projects)'s agents are no change's, and are offered a different,
smaller set: `project`, `orchestrator` (`queue`, `status`, `start`, `await`; its description carries the loop
that [picks up feedback](interface.md#automated-pickup-and-the-orchestrator)), the workspace's `feedback`,
`script` and `prompt` for the project's own, and `change` to list, show and create. The pane's environment says which it is:
`CORVI_PROJECT_WORKSPACE` and `CORVI_PROJECT_ID` in a project's terminal, `CORVI_CHANGE_ID`
in a change's pane, where `CORVI_CHANGE_PROJECT_DIR` is the folder of the change's project. On the
command line `corvi orchestrator <queue|status|start|await>` works from any shell (`--project <id>`
names the project, `--workspace <id>` its workspace); `start` exits `4` when no slot is free, and `await` exits `6` at its five-minute horizon.

An operation acts on the pane's change unless the call names another as `change`. With the app closed, the
tools still list and a call answers that no server answered.

A call that takes long (an `await` waits up to 30 minutes as a tool) sends progress to harnesses that ask
for it, and every harness registers the server with a tool-call timeout past those 30 minutes (Claude
Code's `timeout` in `.mcp.json`, agy's `timeoutSeconds`, pi's and opencode's `timeout`). For Claude Code
(2.1.337) and agy (1.5.25) that was checked with a real 30-minute call (`scripts/mcp-timeout-probe.ts`):
each answers it, holds a call for exactly the timeout it is given (progress does not extend it), and
without the field lets a 2-minute call finish. opencode does not extend a call on progress either.

Every pane registers the server by itself. Three things to know:

- agy's plugin is installed for every `agy`, so one outside Corvi lists the tools too, under the name
  `corvi_corvi`. There they act on the change a call names, or the nearest `change.json`.
- An `opencode` you type into a pane yourself needs `--standalone` to get Corvi's tools: its shared
  background service never sees a pane's environment.
- A Corvi pane keeps pi's `builtin:mcp` extension on even when the base settings or a harness profile
  exclude it, and the profile view warns that it did.

## Updates

The installed app updates itself from its own checkout. Automatic update checks run only when Corvi
runs as the installed app from a git repository on the remote's default branch. On every start, and every two hours
after that, Corvi checks the remote. When a new version is there, the update icon at the bottom of
the navigation column turns yellow and a **New version available** notice appears: click it to open
the update dialog, or click it away — the same version never asks twice.

The dialog lists the commits since the current version, each linking to its page on GitHub, and
**Update now** runs the update with a step plan: pull, install, and replace the app
bundle while the app runs on. Mostly that takes less than a minute. It takes longer when a new version of Corvi's compiler comes
along, or the first time you install from another worktree, since everything is built again then. With a paired device, and the
tools for it on this computer, it also builds the
[Android app](#on-an-android-phone). Uncommitted changes or unpushed commits in the checkout refuse
the update with the reason in place of the button: Corvi never merges or rebases its own
checkout. A run that stops half way says where it stopped, and **Try again** picks up what is left;
the update icon stays yellow until then. When the steps are done, **Restart now** restarts the app
to use the new version, on the page you were on — the terminals (host sessions) survive the restart. Until then the server
runs the old code, also for the changes it creates, so the update icon stays yellow and opens the
dialog with **Restart now** again. A `corvi` command that this server does not know yet says that Corvi has to be restarted. An agent
that was open during the update keeps the [tools](#agent-tools) of before until you open it again; `corvi` in its shell is the new one. The terminal host keeps running the code it
started with, and is [yours to restart](terminals.md#sessions-and-attachment).

What an install built is kept in `~/.cache/corvi/install` for the next one, apart from what agents build in their worktrees. It
takes about 1 GB, and at most about 4 GB when you install from several worktrees. Uninstalling removes it, and so can you: the
next update takes longer then.

### Installing from another worktree

From the same update dialog, you can switch the installed app to any worktree of the Corvi
repository — including a feature branch worktree, the main checkout, or reinstalling the currently
running checkout after local edits. Pick the worktree in **Another worktree** and click
**Install** (or **Reinstall** for the current checkout). Corvi runs `bun install` and reinstalls
the app from that worktree without running `git pull`, and builds the Android app from it as an update does. If global agent extensions (`opencode`,
`antigravity`) are already installed as symlinks, a checkbox lets you repoint them to the chosen
worktree in the same step plan.

While running from a non-default branch or worktree, automatic update checks are disabled, but the
update icon stays visible in the bottom row so you can always open the dialog and switch back to
the main checkout.

### Trying another worktree

**Try it**, beside **Install**, opens the Corvi of that worktree without installing it, beside the one you use. It gets a
window and a server of its own, over an example change in a throwaway folder: terminals and git work in it, and none of your
changes, settings or terminals are there. Its title and the top of its column say which branch it is. Building it takes some
minutes the first time, and the dialog says how it goes; you can close that meanwhile. Closing the window
ends its server and removes the folder. It cannot power the computer off. A worktree from before this existed cannot be tried.

## Troubleshooting

When the window says that Corvi does not answer, look at the end of the log. A window that does not open on Linux or Windows
says why when it is started from a terminal: `corvi start`. On Linux it needs a Vulkan driver to draw.
