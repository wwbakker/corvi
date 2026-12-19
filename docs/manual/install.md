# Installing and running

## Requirements

- Bun for dependency installation, builds, and development commands.
- Node 24+ for the development server and test servers.
- Git for repositories.
- `gh` and `az` for the GitHub and Azure DevOps integrations you use.
- Jira needs no CLI; configure its site, account, and token in Corvi.
- For agents in Corvi's terminals: pi 1.5 or later (its MCP support carries Corvi's tools; an older
  pi gets a pointer to the command line instead), opencode, Claude Code, or the Antigravity CLI
  (`agy` 1.5 or later).

```sh
bun install --frozen-lockfile
bun run dev
```

Development serves `http://127.0.0.1:4000`. The page is built ahead of time: `bun run dev`
builds it first (`bun run build:web`, into `apps/web/dist`), and `bun run dev:web` watches the
page's sources and rebuilds as you edit. The server itself only serves the built files.

Electron and node-pty are installed with the project, and `bun install` fetches the Nerd Fonts
symbols the terminals draw icons with ([Monospace font](interface.md#monospace-font)). The pinned node-pty version includes
prebuilds for the supported platforms: Apple silicon macOS and Linux x64/arm64. Intel Macs are not
supported: nothing tests node-pty's Intel macOS prebuild. Do not assume unsupported platforms can
build it without additional tools. An installed Electron app runs its server on Electron's Node,
not Bun.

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

Every line the server writes starts with its time (`[2026-12-07T16:41:17.000Z] …`), as the lines
of the agents' extensions do. A request that may have changed something leaves one line: its
method, its path and the status it was answered with (`POST /api/changes/PROJ-12/subagents 200`),
without its query or body. Requests that only read are not logged, and neither are the agents'
status reports.

The installed app records the checkout it runs from. Reinstall after moving the checkout or
changing the desktop host/installer; server and page edits are read on the next launch.
`app:install` leaves the app running on the new build when it is done — starting it if it was
not open, quitting and replacing a running installed app first — so do not use it as a test command.
It quits the app and the server it started, and leaves the terminal host running, so the shells in
its windows survive the reinstall.

The update's own last step adds `--in-place <bundle>`: it replaces that bundle and leaves the app
running, because the app asking for its own reinstall is the app the terminal form would quit. The
new build is loaded by **Restart now**, or by the next launch.

The application starts through an interactive login shell so tools and exported credentials can
be found. If an integration works in a terminal but not the app, check the environment provided by
that shell. Do not put credentials into logs when diagnosing it.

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
it paired and last authenticated, and **Revoke**. Revoking ends that device's access on its next
request and invalidates any outstanding pairing code. A device token grants full access as you, so
revoke a lost device promptly.

If another Corvi shows this machine's workspace as **Unavailable**, the reason it prints names the
step that went wrong — nothing published, nothing listening behind it, asleep, or a token refused.
[What the reason means](configuration.md#what-the-reason-means) is the checklist.

## The command line

The launcher is also the CLI. `corvi start` opens the app window (what bare `corvi` used to do);
`corvi stop` stops the servers recorded in the state directory; anything else is a control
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
`2` usage, `3` no server answered (or none owned the change), `4` the server refused the request,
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
takes; `add <path>` takes `--location new|original`, `--branch change|current|existing` (an
`existing` branch needs `--branch-name <name>`, and a name goes only with `existing`), `--base`,
`--target` and `--force`, and re-sets a path already listed; `remove <name> [--force]` drops one.
Both `create` and `repository` check their arguments before discovery, so a bad flag or missing
argument is `2` whether or not a server is running — as is `--location new` with `--branch
current`, since a new worktree cannot take the branch a source checkout has checked out.

Each group prints its own usage — bare `corvi change`, `corvi script`, `corvi prompt` or `corvi subagent` — and
the subagent one carries the delegation recipe an orchestrating agent follows. SubagentProfile keys are
discoverable (`corvi subagent profile list` answers with what `create` accepts); the profile, script and
prompt files themselves are made and edited in the Configuration view, or with your own tools. An agent running in a Corvi terminal gets the same operations as tools
(see [agent tools](#agent-tools)).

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

This dispatch is Linux's: no `corvi` is installed on macOS at all. Inside Corvi's own terminals
the CLI is available on both platforms — the server puts its checkout's `apps/cli-and-mcp/bin/corvi` shim
in front of every shell it starts, and it never shadows anything: where a `corvi` already resolves
— the Linux launcher, or another checkout's shim on PATH — that one keeps winning (of several
checkouts' shims, the one already on PATH is the one Corvi terminals use). Anywhere else it is
`bun run cli` in the checkout. A
pane's shell keeps the entry while its startup only prepends to PATH; a shell that replaces PATH
outright loses it, and `corvi` then needs the checkout. `corvi start` and `corvi stop` remain the
Linux launcher's commands; every other command the launcher hands to the checkout's shim. A
launcher installed before the CLI moved to `apps/cli-and-mcp` still names the old path: run
`bun run app:install` once to write the current one. `corvi stop` stops the servers the desktop window recorded in its
pid-files; a dev server (`bun run dev`) records itself for discovery but has no pid-file, so stop
it where it was started.

## Agent tools

An agent running in a Corvi terminal — pi, opencode, Claude Code or agy — has the change's operations
as tools, served by `corvi mcp`: an MCP server over stdio that the harness starts as a child
process and that ends with it. Eight tools, each with an `operation` field (seven in a pane whose
workflow [delegates elsewhere](changes.md#subagents)), and one more in a pane whose questions go
through Corvi:

- `change`: the change's record, phase and repositories.
- `workflow`: the change's workflow — `show` once for the whole of it, `step` for the step it is
  at, `done` (with an outcome and a note) when that step is finished, `proceed` after the user
  says continue at a halt, and the edits (`add`, `remove`, `connect`, `halt`, …). Its description
  tells the agent how to follow it ([workflows](changes.md#workflows)).
- `subagent`: create, send, await, read the result or the pane's `screen`, open and close; its description carries the
  delegation recipe — await the turn you sent rather than polling. Not offered in a pane of a change
  whose workflow said `subagents: harness` or `subagents: none` when the pane opened
  ([workflows](changes.md#subagents)), which the pane's environment records as `CORVI_SUBAGENTS`.
- `script`: list the change's scripts and run one.
- `prompt`: list the change's prompts and send one.
- `terminal`: the change's terminal windows, to read — `list` them, and `screen` for what one shows as
  text ([reading a pane](terminals.md#reading-a-pane-as-text)). It types nothing. Also
  `corvi terminal <list|screen>` on the command line.
- `browser`: the change's [browser tabs](interface.md#browser-tabs) — `open` a web page as a tab for
  the user to see (its dev server, a pull request), `list` them with their ids, and `close` one. A
  tab an agent opens lands at the end of the tab row without taking the screen. It can read a tab
  back — `screenshot` saves a PNG and prints its path, `text` prints the page's text — through a
  desktop app window that has the change open, and only for a page on the machine's loopback or a
  private network address ([browser tabs](interface.md#browser-tabs)); it cannot drive the page. Also
  `corvi browser <open|list|close|screenshot|text>` on the command line.
- `setup`: the script, prompt, subagent and harness profile files, the workflow template and workflow step
  files, the harnesses and the workspaces.
- `feedback`: create, list, inspect, update, comment on, set status (with an optional `note` saying
  why), merge, delete and convert workspace feedback entries (also on the command line as
  `corvi feedback <create|list|get|update|comment|set-status|merge|delete|convert>`).
  Requires a change context (`CORVI_CHANGE_ID`, `--change` or a `change.json`); context metadata
  (workspace, machine, change, repositories, harness, agent, session) is filled in by the server,
  and local image paths are copied into the entry.
- `inbox`: only in a pane of a change whose workflow said `questions: corvi` when the pane opened
  ([workflows](changes.md#questions)), which the pane's environment records as
  `CORVI_QUESTIONS=corvi`. `ask` posts one to four questions, each with a short `header` (at most 12 characters), two to
  four `options` (`label`, `description`) and `recommended: true` on exactly one of them, and
  returns at once: the agent goes on working on its recommendations. A question with `wait: true`
  is one the agent cannot go on without, such as permission to go past a limit its step sets:
  `ask` then tells it to stop until the user answers. `read` returns the user's
  answers that differ from what the agent was working on, and the first answer to a question it
  waits for, and marks them read, and ends with how the
  questions stand (how many are still open, waited for, answered as recommended, or answered
  differently): any other answer that confirms the recommendation is never unread. `questions` lists
  every question with what to work on, and `withdraw` takes one back. While there are unread
  answers, every other tool result (and every `corvi` command's output in that pane) ends with a
  line saying so. On the command line the questions are JSON: `corvi inbox ask --from <file>`, or
  on stdin.

The [feedback orchestrator](interface.md#automated-pickup-and-the-orchestrator)'s pane is not a
change's, and is offered a different, smaller set: `orchestrator` (`queue`, `status`, `start`,
`await`; its description carries the loop), `feedback` for its workspace without `convert` and
`delete`, and `change` with `list` and `show` only. The pane's environment says which it is:
`CORVI_ORCHESTRATOR_WORKSPACE` there, `CORVI_CHANGE_ID` in a change's pane. On the command line
`corvi orchestrator <queue|status|start|await|screen>` works from any shell (`--workspace <id>` names the
workspace); `start` exits `4` when no slot is free, and `await` exits `6` at its five-minute horizon.

They are the command line's operations, generated from the same table, with the same checks: a
mistake or a refusal comes back as an error result saying what went wrong, in the tools' own
names (`branchName`, `force: true`). An operation acts on the pane's change unless the call names
another as `change` — the next steps `change create` answers do, since the creating session
usually belongs to a different change.
The extensions' own protocol (`corvi status`, `subagent next` and `turn`, `inbox next`) stays on the command
line and is not offered as a tool. Each call finds the server the way the CLI does, so a pane
outlives a restarted app; with the app closed, the tools still list and a call answers that no
server answered. A call that takes long (an `await` waits up to 30 minutes as a tool) sends
progress to harnesses that ask for it, and every harness registers the server with a tool-call
timeout past those 30 minutes (Claude Code's `timeout` in `.mcp.json`, agy's `timeoutSeconds`,
pi's and opencode's `timeout`). For Claude Code (2.1.337) and agy (1.5.25) that was checked with a
real 30-minute call (`scripts/mcp-timeout-probe.ts`): each answers it, holds a call for exactly the
timeout it is given (progress does not extend it), and without the field lets a 2-minute call finish.

Every pane registers the server, and outside Corvi only agy sees it. Claude Code gets it from
Corvi's plugin (`integrations/claude/.mcp.json`); agy from its installed plugin
(`integrations/antigravity/plugin/mcp_config.json`), where agy names the server `corvi_corvi` (plugin,
then server). That plugin is installed for every `agy`, so one outside Corvi lists the tools too;
there they act on the change a call names or the nearest `change.json`, as the command line does
outside a pane. opencode gets it from the pane's
`OPENCODE_CONFIG_CONTENT`, merged into a value you set yourself, offered directly rather than in
opencode's code mode and with a 31-minute timeout (opencode does not extend a call on progress).
opencode 2 otherwise attaches to its shared background service, which never sees a pane's
environment, so the opencode Corvi starts runs with `--standalone` (a private server per window);
an `opencode` you type into a pane yourself needs that flag too to get Corvi's tools. pi gets it
from Corvi's extension, which
registers it with its tools declared directly to the model. pi runs MCP servers through its
`builtin:mcp` extension, so a Corvi pane keeps that on even when the base settings or a harness
profile exclude it, and the profile view warns that it did.

## Updates

The installed app updates itself from its own checkout. Automatic update checks run only when Corvi
runs as the installed app from a git repository on the remote's default branch — a development
server or the browser-fallback launcher never sees the feature. On every start, and every two hours
after that, Corvi checks the remote. When a new version is there, the update icon at the bottom of
the navigation column turns yellow and a **New version available** notice appears: click it to open
the update dialog, or click it away — the same version never asks twice.

The dialog lists the commits since the current version, each linking to its page on GitHub, and
**Update now** runs the update — `git pull --ff-only`, `bun install`, and the reinstall, which
rebuilds the page and replaces the installed app bundle with the app still running — with a step
plan while it runs. Uncommitted changes or unpushed commits in the checkout refuse
the update with the reason in place of the button: Corvi never merges or rebases its own
checkout. A run that stops half way says where it stopped, and **Try again** picks up what is left;
the update icon stays yellow until then. When the steps are done, **Restart now** restarts the app
to use the new version — the terminals (host sessions) survive the restart. Until then the server
runs the old code, also for the changes it creates, so the update icon stays yellow and opens the
dialog with **Restart now** again. The host itself keeps running the code it started with; when that
is no longer what the server runs, the restart icon in the bottom row offers to replace it, and asks
first (see [terminals](terminals.md#sessions-and-attachment)). The pi and opencode extensions are
symlinks into the checkout and follow the update; see [the manual](terminals.md) for their
protocols.

### Installing from another worktree

From the same update dialog, you can switch the installed app to any worktree of the Corvi
repository — including a feature branch worktree, the main checkout, or reinstalling the currently
running checkout after local edits. Pick the worktree in **Install from worktree** and click
**Install** (or **Reinstall** for the current checkout). Corvi runs `bun install` and reinstalls
the app from that worktree without running `git pull`. If global agent extensions (`opencode`,
`antigravity`) are already installed as symlinks, a checkbox lets you repoint them to the chosen
worktree in the same step plan.

While running from a non-default branch or worktree, automatic update checks are disabled, but the
update icon stays visible in the bottom row so you can always open the dialog and switch back to
the main checkout. On Linux, upgrading from a Corvi install created before worktree switching was
added requires one manual quit and relaunch so the updated launcher and restart handler take effect.

## Browser use

Any browser can open the development server. The page includes a web manifest and icons:

- Safari: File → **Add to Dock**.
- Chrome: use **Install page as app** in the browser menu.

A standalone window uses the full width; a browser tab keeps a readable content column. Localhost
is a secure context for browser APIs and does not require TLS.

## Troubleshooting and development tools

A server that cannot find a built page should report a startup failure. Check the log and run
`bun run build:web` in the correct checkout (the installers and `bun run dev` do it first). A
non-JSON API response can indicate an outdated server; confirm which instance you are using
rather than stopping a process by port.

For screenshots, browser checks, and isolated desktop testing, see [the interface](interface.md#checking-the-interface)
and the contributor [testing guide](../guides/testing.md). Never automate the installed app as a
test fixture.
