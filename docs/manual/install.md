# Installing and running

## Requirements

- Bun for dependency installation, builds, and development commands.
- Node 24+ for the development server and test servers.
- Clang 16 or newer, which builds the terminal host: on macOS `xcode-select --install`, on Linux the package
  `clang`. Its compiler, [Blood](https://github.com/anomalyco/blood), is downloaded when it is not installed.
- Git for repositories.
- `gh` and `az` for the GitHub and Azure DevOps integrations you use.
- Jira needs no CLI; configure its site, account, and token in Corvi.
- For agents in Corvi's terminals: pi 1.5 or later (its MCP support carries Corvi's tools; an older
  pi gets a pointer to the command line instead), opencode, Claude Code, or the Antigravity CLI
  (`agy` 1.5 or later).

```sh
bun run setup
bun run dev
```

Development serves `http://127.0.0.1:4000`. The server serves the page as it was built when
`bun run dev` started; `bun run dev:web` rebuilds it as you edit.

Supported platforms are Apple silicon Macs with macOS 15 or newer, and Linux x64/arm64 with glibc 2.27 or
newer. An x64 processor has to be an Intel Haswell (2013), an AMD Zen (2017) or newer. Intel Macs are not
supported.

## Desktop application

```sh
bun run app:install
bun run app:uninstall
```

On macOS the installer creates `~/Applications/Corvi.app`. On Linux it installs a desktop entry,
icons, and a `corvi` launcher. The application starts its own server on a fresh port, displays a
startup screen until it is ready, and stops that server on quit. It does not stop a separately
started development server. The terminal host sessions survive application/server shutdown.

| | Development | Installed application |
| --- | --- | --- |
| Start | `bun run dev` | App icon or launcher |
| Port | 4000 by default | Fresh port each launch |
| Source changes | Server watches; rebuild the page with `bun run dev:web` | Picked up on next launch |
| Logs | Starting terminal | Platform log file |

The log has one line for each request that may have changed something, with its time, method, path and
status. Requests that only read are not logged.

The installed app records the checkout it runs from. Reinstall after moving the checkout or
changing the desktop host/installer; server and page edits are read on the next launch.
`app:install` leaves the app running on the new build when it is done — starting it if it was
not open, quitting and replacing a running installed app first — so do not use it as a test command.
It quits the app and the server it started, and leaves the terminal host running, so the shells in
its windows survive the reinstall.

The application starts through an interactive login shell so tools and exported credentials can
be found. If an integration works in a terminal but not the app, check the environment provided by
that shell. Do not put credentials into logs when diagnosing it.

### The window in Blood

Beside the application there is a second window on the same Corvi, written in
[Blood](../principles/decisions/desktop-in-blood.decision.md) and drawn without a browser. It is not installed; it runs from
the checkout:

```sh
bun run app:blood                                 # on the Corvi that runs here, or on one it starts
bun run app:blood --server http://127.0.0.1:43117 # on the Corvi that runs there
```

It needs Clang, and on Linux a Vulkan driver and the development files of Wayland, XCB, xkbcommon, FreeType,
HarfBuzz and Fontconfig, and `bwrap` and `unzip` when wgpu-native is not installed. The first start builds it, which takes a minute or so. Both windows can be open at once. A
terminal is live in one of them at a time, as between two browsers.

It has the pages, terminals and keys of the application. What differs:

- A browser tab keeps its place in the row, and a click opens the page in your own browser. An agent cannot read or
  drive a page there: for that, open the change in the application.
- Dropping a file on a terminal does nothing. Paste a picture, or type the path.
- In the text of a configuration file, problems stand above it. Nothing is completed or underlined as you type.
- Finding in a text has no regular expressions, and the comparison with a built-in is changed in the file, not in the
  comparison.
- The interface goes up to 150% on Linux. Another monospace font cannot be chosen on macOS.
- Emoji in a terminal have no colour on Linux.
- Screen readers do not see it on Linux, and input methods do not work under Wayland.

### macOS

Logs are written to `~/Library/Logs/corvi.log`. The window supports native traffic lights,
notifications, external links, dialogs, and the terminal clipboard shortcuts.

### Linux

The installer uses:

- `~/.local/share/applications/corvi.desktop`
- `~/.local/share/icons/hicolor/` for icons
- `~/.local/bin/corvi` for the launcher
- `~/.local/share/corvi/app` for the Electron host
- `~/.local/state/corvi/log` for logs

Icon rendering uses `rsvg-convert` when available. The launcher has a Chromium app-mode fallback
when Electron is unavailable; that mode may leave its server running after the browser closes.
`corvi stop` checks recorded server identities before stopping them. Uninstalling leaves logs.

## Remote access

Corvi is local by default: the server binds loopback and only this machine can open it. Remote
access adds a second **loopback** listener that `tailscale serve` publishes on your tailnet, so a
client on another machine — a browser, or the desktop app pointed at the URL — reaches this
server. It never binds a network interface, and nothing is reachable without a paired device's
token.

Prerequisites: [Tailscale](https://tailscale.com) installed and logged in on this machine, with a
tailnet DNS name. Tailscale issues the TLS certificate, so the published origin is a secure
context and the clipboard, notifications and terminal APIs work there. Then, in Settings:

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
4. On the other machine, open the published URL. An unpaired page shows a **Pair this device**
   screen; enter the code and a name. The device is paired, and its token goes into an `HttpOnly`
   cookie so page JavaScript never sees it.

That other machine then runs Corvi's page against this server: its terminals, changes,
integrations and CLI run *here*. The published URL opens in a **browser** — an installed desktop
app only ever loads its own loopback server, so it cannot be pointed at the tailnet URL. To see
this server's work in a desktop app instead, add this server as a remote workspace to that app's
own Corvi: **Settings → Workspace → Contexts**, then **Hosted on another server**; or use the
[workspaces](configuration.md#workspaces) file format.

Manage paired devices under Settings → Remote → Devices: the list shows each device's name, when
it paired and last authenticated, and **Revoke**. Revoking ends that device's access at once, closes
the terminals it has open, and invalidates any outstanding pairing code. A device token grants full
access as you, so revoke a lost device promptly.

### On an Android phone

The Android app shows the changes in progress, lets you use their terminals, answers their agents'
questions, makes new changes, and notifies you when an agent needs you. It is not in a store: your computer
builds it from Corvi's source. That needs a JDK, `zip`
and the Android SDK with its NDK. `bun apps/android/src/build.ts --check`, in Corvi's folder, names what is missing.

**The first install** goes over USB. Turn on USB debugging in the phone's developer options, connect it, and
choose **Install on connected phone** in the [update dialog](#updates). The dialog shows this only on a
computer that can build the app. Without the installed app, run `bun install` and
`bun apps/android/src/build.ts --install`.

The phone needs Tailscale, signed in to the same tailnet. Open the app, enter the published address and a
pairing code from the steps above, and connect. The phone then stands in the device list like any other,
and is revoked there.

A terminal is live on one screen at a time, as between two computers: opening it on the phone takes it from
the desktop and gives it the phone's size, and either side can take it back. Tap a terminal for the
keyboard, drag to scroll, and pinch to change the text size.

**Updates.** Once a device is paired, updating Corvi builds the Android app too. After Corvi restarts, the
phone notifies you of the new version and shows it above the list of changes: tap **Update**. The first time,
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
[what notifies](terminals.md#attention-notifications), and the phone follows it. The phone stays silent
while you use Corvi on the computer, and starts two minutes after you last did. Turn them off for this
phone below the list of changes.

**New change.** Give it a title, say what should change, and choose the repositories and a workflow. The
list holds the repositories you used lately; add another on the computer. With a workflow, an agent starts
on it at once, unless you turn that off.

**Voice.** Tap **mic** below a terminal, or **Speak** at a text field, and talk: the words appear as you
speak. **Done** puts the text at the cursor; in a terminal you press Enter yourself. Your computer turns the
speech into text, and nothing is sent anywhere else. Set that up once, in Corvi's folder on the computer:

```sh
bun run voice:setup
```

It builds a small program, for which it needs [Rust](https://rustup.rs), CMake and Clang, and downloads a
speech model for English. `--model <name>` takes another of
[Whisper's models](https://huggingface.co/ggerganov/whisper.cpp): a larger one makes fewer mistakes and is
slower, and one without `.en` in its name, such as `small`, understands other languages.

If another Corvi shows this machine's workspace as **Unavailable**, the reason it prints names the
step that went wrong — nothing published, nothing listening behind it, asleep, or a token refused.
[What the reason means](configuration.md#what-the-reason-means) is the checklist.

## The command line

The launcher is also the CLI. `corvi start` opens the app window; `corvi stop` stops the servers recorded in the state directory; anything else is a control
command over the running server:

```sh
corvi change list
corvi change create PROJ-2 --title "A new idea"
corvi change repository list --change PROJ-1
corvi change show --change PROJ-1
corvi change phase Implementation --change PROJ-1
corvi script list --change PROJ-1
corvi script run test --change PROJ-1
corvi prompt run review --change PROJ-1
```

Every command takes `--json` and then prints one JSON value on success or a JSON error envelope
on failure. The exit code says what happened without reading the text: `0` success, `1` failure,
`2` usage (also with no server running), `3` no server answered (or none owned the change), `4` the server refused the request,
`5` an await ended because a window was lost, or a turn was interrupted or failed, `6` an await waited its
whole `--wait-seconds` with nothing settled — it lists how each subagent stands; await again.
`--change` defaults to `CORVI_CHANGE_ID` — which the app sets in every pane of a change's
session — and then to the nearest `change.json` at or above the working directory.

`corvi change create <id> --title <title> [--branch <name>] [--workspace <id>] [--workflow <template>]`
makes an `Ideation` change, with the title required; `--workspace` picks the workspace whose
changes root the recipe's `PLAN.md` path names, and `--workflow` the workflow template it starts on
(`""` for none; without it, the `defaultWorkflow` setting's). Its response prints the next steps: write the change's
`PLAN.md`, add repositories, then `change phase Implementation`. Every `corvi` command in that
recipe carries
`--change <id>`, because the creating session usually belongs to a different change. `corvi change
repository` gives a change its checkouts: `repository list` shows them and the names `remove`
takes; `add <path>` takes `--location new|original`, `--kind worktree|clone` (with `new`; a worktree
without it), `--branch change|current|existing` (an
`existing` branch needs `--branch-name <name>`, and a name goes only with `existing`), `--base`,
`--target` and `--force`, and re-sets a path already listed; `remove <name> [--force]` drops one.
`--location new` cannot go with `--branch current`, since a new worktree cannot take the branch a source
checkout has checked out.

Each group prints its own usage: bare `corvi change`, `corvi script`, `corvi prompt` or `corvi subagent`.

The CLI talks to the running server, so with the app closed a control command fails loudly rather
than editing files behind the server's back. It finds the server through `CORVI_URL`, then the
record the server writes at startup (`$XDG_STATE_HOME/corvi/corvi-app-<port>.json`), then the
window's pid-files, then `http://127.0.0.1:4000`. An explicit `--server` or `CORVI_URL` that
answers wins outright; otherwise the server that owns the change is used, and the answer is
ambiguous (`CORVI_URL` names one) only when several servers answer and none or more than one owns
it. An await that loses its server looks for it the same way, so it goes on when the app restarts on
another port; it moves only to the one server that owns the change (for `orchestrator await`, which
names no change, the only one that answers besides the 4000 default), and never away from an explicit
address that answered.

No `corvi` is installed on macOS. Inside Corvi's own terminals the CLI is available on both platforms;
where a `corvi` already resolves on your `PATH`, that one wins, and a shell whose startup replaces `PATH`
outright loses it. Anywhere else it is `bun run cli` in the checkout. `corvi start` and `corvi stop` are
the Linux launcher's only. `corvi stop` does not stop a dev server: stop it where it was started.

## Agent tools

An agent running in a Corvi terminal (pi, opencode, Claude Code or agy) has the change's operations as
tools, served by `corvi mcp`, an MCP server over stdio. They are the command line's operations with the
same checks, each tool with an `operation` field:

- `change`: the change's record, phase and repositories.
- `workflow`: reading and following the change's workflow, and editing it
  ([workflows](changes.md#workflows)).
- `subagent`: delegating to [subagents](subagents.md). Not offered in a pane of a change whose workflow
  said `subagents: harness` or `none` when the pane opened ([workflows](changes.md#subagents)).
- `script`: list the change's scripts and run one.
- `prompt`: list the change's prompts and send one.
- `terminal`: the change's terminal windows, to read — `list` them, and `screen` for what one shows as
  text ([reading a pane](terminals.md#reading-a-pane-as-text)). It types nothing. Also
  `corvi terminal <list|screen>` on the command line.
- `browser`: the change's [browser tabs](interface.md#browser-tabs): open, list and close them, and read one back
  (`screenshot`, `text`) under the limits described there. It cannot drive the page. Also
  `corvi browser <open|list|close|screenshot|text>` on the command line.
- `setup`: the script, prompt, subagent and harness profile files, the workflow template and workflow step
  files, the harnesses and the workspaces.
- `feedback`: create, list, inspect, update, comment on, set status (with an optional `note` saying
  why), merge, delete and convert workspace feedback entries (also on the command line as
  `corvi feedback <create|list|get|update|comment|set-status|merge|delete|convert>`).
  Requires a change context (`CORVI_CHANGE_ID`, `--change` or a `change.json`); context metadata
  (workspace, machine, change, repositories, harness, agent, session) is filled in by the server,
  and local image paths are copied into the entry.
- `project`: the workspace's [projects](interface.md#projects): `list` them, `show` one for its folder and
  repositories, and `create` one, and `schedule.list`, `schedule.create` and `schedule.run` for its
  [schedules](interface.md#schedules). Its files are read and written as files. Also
  `corvi project <list|show|create>` and `corvi project schedule <list|create|run>` on the command line; `corvi change create --project <id>` makes a
  change in one.
- `inbox`: the questions for you, only in a pane of a change whose workflow said `questions: corvi` when
  the pane opened ([workflows](changes.md#questions)). `ask` posts one to four questions, each with a
  `header` of at most 12 characters, two to four `options` and `recommended: true` on exactly one, and
  returns at once: the agent works on with its recommendations. `wait: true` marks one it must stop for.
  `read` returns the answers that differ from what the agent was working on, and the first answer to a
  question it waits for. `questions` lists them all, and `withdraw` takes one back. While there are unread
  answers, every other tool result says so. On the command line the questions are JSON:
  `corvi inbox ask --from <file>`, or on stdin.

The panes of a [project](interface.md#projects)'s agents are no change's, and are offered a different,
smaller set: `project`, `orchestrator` (`queue`, `status`, `start`, `await`; its description carries the loop
that [picks up feedback](interface.md#automated-pickup-and-the-orchestrator)), the workspace's `feedback`,
and `change` to list, show and create. The pane's environment says which it is:
`CORVI_PROJECT_WORKSPACE` and `CORVI_PROJECT_ID` in a project's terminal, `CORVI_CHANGE_ID`
in a change's pane, where `CORVI_CHANGE_PROJECT_DIR` is the folder of the change's project. On the
command line `corvi orchestrator <queue|status|start|await|screen>` works from any shell (`--project <id>`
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
runs as the installed app from a git repository on the remote's default branch — a development
server or the browser-fallback launcher never sees the feature. On every start, and every two hours
after that, Corvi checks the remote. When a new version is there, the update icon at the bottom of
the navigation column turns yellow and a **New version available** notice appears: click it to open
the update dialog, or click it away — the same version never asks twice.

The dialog lists the commits since the current version, each linking to its page on GitHub, and
**Update now** runs the update with a step plan: pull, install, and replace the app
bundle while the app runs on. With a paired device, and the tools for it on this computer, it also builds the
[Android app](#on-an-android-phone). Uncommitted changes or unpushed commits in the checkout refuse
the update with the reason in place of the button: Corvi never merges or rebases its own
checkout. A run that stops half way says where it stopped, and **Try again** picks up what is left;
the update icon stays yellow until then. When the steps are done, **Restart now** restarts the app
to use the new version — the terminals (host sessions) survive the restart. Until then the server
runs the old code, also for the changes it creates, so the update icon stays yellow and opens the
dialog with **Restart now** again. The terminal host keeps running the code it
started with, and is [yours to restart](terminals.md#sessions-and-attachment).

### Installing from another worktree

From the same update dialog, you can switch the installed app to any worktree of the Corvi
repository — including a feature branch worktree, the main checkout, or reinstalling the currently
running checkout after local edits. Pick the worktree in **Install from worktree** and click
**Install** (or **Reinstall** for the current checkout). Corvi runs `bun install` and reinstalls
the app from that worktree without running `git pull`, and builds the Android app from it as an update does. If global agent extensions (`opencode`,
`antigravity`) are already installed as symlinks, a checkbox lets you repoint them to the chosen
worktree in the same step plan.

While running from a non-default branch or worktree, automatic update checks are disabled, but the
update icon stays visible in the bottom row so you can always open the dialog and switch back to
the main checkout.

## Browser use

Any browser can open the development server. The page includes a web manifest and icons:

- Safari: File → **Add to Dock**.
- Chrome: use **Install page as app** in the browser menu.

A standalone window uses the full width; a browser tab keeps a readable content column. Localhost
is a secure context for browser APIs and does not require TLS.

## Troubleshooting

A server that cannot find a built page should report a startup failure. Check the log and run
`bun run build:web` in the correct checkout (the installers and `bun run dev` do it first). A
non-JSON API response can indicate an outdated server; confirm which instance you are using
rather than stopping a process by port.
