# Terminals

![A change's terminal](../images/terminal.png)

## Sessions and attachment

A change's terminals are **host sessions**: one long-lived terminal host per Corvi state directory owns
the shells, and the window attaches to them. Closing the window or restarting Corvi only detaches: the
shells keep running, and the next window shows them with their scrollback. Completing or cancelling a
change ends its sessions. A machine reboot ends them all; agents can then
[resume their conversation](#resuming-a-session).

A window is created only by an explicit open (**+**, a split) or by work you started (a script run, a
subagent). Arriving at a change or its dashboard starts nothing.

**In several places at once.** Any number of windows and phones can have the same terminal open. All show what it prints, and you
can type in each. A program has one size, so one of them decides the columns and rows: the one that had it open first. The others draw
that size, in smaller text when it does not fit, and offer **Take over** (**Use it here** on the phone), which has the size decided there.
When it does not fit in the smallest text either, you see the part with the cursor. Scroll or drag to see the rest; typing brings you back.

When the one that decided the size closes, or is a phone that is put away, another that still has the terminal open decides. A window keeps
each terminal that it showed open, also out of sight.

A pane whose shell exited says that this shell ended; the change's other terminals are unaffected. Starting, connecting
and reconnecting are connection states, not lost shells, and recover by themselves.

**The host's age.** Every checkout on this machine shares one host. When the running one was started by
another checkout or another build, Corvi keeps it and shows a yellow icon in the navigation column's
bottom row. It says what differs and what a restart would close: a restart ends every shell, agent and
script run in the host, so only you start one.

**Remote workspaces.** A remote change's shells and agents run on the remote machine; everything else
works the same. While the workspace cannot be reached, its terminals disconnect and what you type goes
nowhere; they re-attach by themselves when it returns.

## Windows and navigation

A window's default name is where its shell is, relative to the change, with the foreground process in
brackets: `corvi (gradle)` while a build runs, `corvi (zsh)` at a prompt. A script's label or an agent's
session name wins over that, and a name you gave wins over everything.

- **Rename** and **Close** are in a tab's right-click menu. An empty name restores the default. A name
  survives restarts and goes with the window.
- **Close** ends every pane of the window. It asks first when something still runs: a command, a script
  run, an editor, or an agent in the middle of a turn. An agent waiting at its prompt does not count,
  because its session can be resumed.
- With the `contextMenu` setting off, neither this menu nor the terminal's own opens.
- A dot on a tab, and on the change's activity icon, says that a background window printed something since
  you left it. It goes when you open that window. An agent's window never gets it: its icon already says whether it works or wants you.
- Your windows open at the start of the row and background work at its end, without taking the screen.
- A prompt is pasted only into an agent window, and a script for the current window runs only in a plain
  shell.

While a change's terminal is on screen, what you type goes to it, also after you click a button or an
empty part of the window. A dialog, a field, an editor, selected text, or a button you reached with `Tab`
keeps the keyboard while you use it.

## Reading a pane as text

`corvi terminal list` prints the change's windows with their ids, and `corvi terminal screen` prints what
one shows, as plain text: the rows as they are drawn, under a line that says which window it is and its
size. Agents have the same two as their `terminal` tool ([agent tools](install.md#agent-tools)).

- `--window <id>` names the window; without it, the active one. A split window is read at its focused
  pane; `--pane <id>` reads another.
- `--lines <n>` adds up to 1000 rows of scrollback above the screen. A full-screen program has none.
- `corvi subagent screen <id>` reads a subagent's pane.

Reading changes nothing: nothing is typed, resized or selected, and an open terminal tab stays
attached. A window that has ended still prints what it last showed, with when and how it ended. Corvi keeps
that for the 64 windows that ended last, until it restarts; after that the read says it is gone.

## Agent status and the reporter protocol

An agent can say what it is doing in its session: **working** or **waiting** for you (a subagent
waits for its orchestrator), what the session is called, and the first sentence of its last answer.
A small reporter inside the agent publishes these facts with `corvi status`. Corvi uses them for the
tab's name, colour and note, for [notifications](#attention-notifications) and for
[Power down when done](#power-down-when-done). An agent without a reporter looks like a plain process.

| Fact | Values | Meaning |
| --- | --- | --- |
| status | `working` \| `waiting` | working: a run is in flight or retrying. waiting: settled and idle. |
| reason | `done` \| `input` | why it is waiting (`corvi status waiting --reason input`): done — the turn settled; input — it wants you to act (a permission prompt, a question, a failed turn). Optional. |
| blocked | present or absent, with `waiting` | the turn waits on a prompt of its own, not at its end (`--blocked`). Corvi types nothing into such a session, since the typed return would answer the prompt. |
| name | `pi` \| `opencode` \| `claude` \| `antigravity` | which agent reports from this session. |
| session name | free text | the session's own name, once the agent has one. |
| agent session | free text | the harness's own id of the session (`--agent-session <id>`), which it [resumes](#resuming-a-session) by. Kept across a Corvi restart. |
| message | free text | the first sentence (at most 180 characters) of the last answer. |

A session names itself with the `CORVI_SESSION_ID` in its environment. A program that cannot run the
CLI may write the same facts as an OSC 1337 `corvi=<base64 json>` sequence instead. A status is cleared
when its session ends.

### What each agent reports

- On Claude Code, agy and opencode, work a turn left running in the background (a shell, a subagent, a
  monitor) keeps the session **working**, because it wakes the session when it finishes. pi waits as soon
  as its agent has settled; a retry or a compaction is not settled. A scheduled wake-up (`/loop`, a cron) does
  not, nor does Claude Code's watch on an artifact it published.
- When Claude Code compacts a conversation, its own or that of one of its subagents, the session stays what it was.
- A turn that fails reads **waiting** for your input, with the error as its message. So does one blocked
  on a permission prompt or a question; **Power down when done** may go ahead then.
- **Claude Code** runs no hook when you interrupt a turn with Esc, so the window keeps saying working
  until the next turn settles.
- **agy** runs no hook for a permission prompt, so a turn blocked on one keeps reading working.

Both errors are on the side that makes **Power down when done** wait longer.

### Installing the reporters

pi and Claude Code get theirs in every Corvi pane, with nothing to install; a `claude` outside Corvi
does not load it. A folder you name in `CLAUDE_CODE_PLUGIN_DIRS` yourself is kept. `claude plugin list` in a pane shows it as `corvi@inline`. opencode (2.x) and agy load
plugins only from their own folder, so theirs is a link:

```sh
bun run extension:install:opencode      # ~/.config/opencode/plugin/corvi.ts
bun run extension:install:antigravity   # ~/.gemini/config/plugins/corvi
```

`bun run extension:uninstall:opencode` and `extension:uninstall:antigravity` remove them. opencode takes a restart to pick up a change, agy a
new session, pi `/reload`. A real file at the destination is left alone. `bun run extension:install:pi` only removes the global link older
versions made.

The links point into a checkout, so installing from another one repoints them. The installed app keeps
them working: an update repoints them, and completing, cancelling or removing a worktree they point
into first repoints them at the app's checkout, or refuses when the app itself runs from there. A
development instance only says which will dangle.

When a window never reports, look in Corvi's log (`~/.local/state/corvi/log`), where an extension writes
its own errors, and for opencode in `~/.local/share/opencode/log/opencode.log`, which says whether it
refused the plugin.

### The shell of Claude Code's commands

Claude Code runs an agent's commands with the aliases of your shell. In a Corvi pane one of them is left out: `ls` is the
real `ls`, since an alias of `eza` lists nothing there, or waits for ever. The commands also get an empty standard input. Your own
terminals keep the alias.

### Trusted folders

Claude Code and agy ask whether you trust a new folder, and every change is one. A `claude` that Corvi
starts does not ask for a directory in a change: Corvi marks the workspace's changes root trusted in
Claude Code's configuration (`~/.claude.json`, or the one in `CLAUDE_CONFIG_DIR`), and a repository
worktree's root when `claude` starts inside one. It removes such entries when their directory is gone.
Nothing outside the changes root is ever trusted for you. An `agy` Corvi starts trusts its directory for
that session only; one you type yourself still asks.

With Omarchy's agent accounts, the trust goes into the selected account's configuration. If that lookup
fails, or another wrapper sets `CLAUDE_CONFIG_DIR` only when it runs `claude`, that `claude` asks once.

## Keyboard and clipboard

- Shift-Enter, Ctrl-Enter, and their combination are sent using extended key sequences for
  applications that support them. Shift-Tab also passes through.
- Drag to select (double-click a word, triple-click a line); middle-click pastes. When a mouse-aware program (pi) is running, hold
  **Shift** while dragging to select.
- Copy with Ctrl-Shift-C or the platform's command key (Cmd-C on macOS, Super-C on Linux), or the
  terminal convention Ctrl-Insert; paste with Ctrl-Shift-V or Cmd-V / Super-V, or Shift-Insert.
  Ctrl-C remains the shell's interrupt shortcut.
- Pasting puts the clipboard's text into the terminal. When the clipboard holds an image (a
  screenshot) and no text, the paste uploads it and pastes its path instead; text wins when both
  are there. Files that were copied in a file manager are pasted as their paths. Plain Ctrl-V is not a paste: it reaches the program as `^V`, which is how pi reads the
  clipboard of the machine it runs on by itself.
- When nothing on the clipboard can be pasted, the window says so. On Linux that is also what you see for a text over 4 MiB, which
  is too large to paste.
- A paste belongs to the terminal it was made on, also when you switch away before the picture is stored.
- Dropping a file on a terminal does nothing yet: copy and paste it.
- Pictures are stored in the change's directory, in `.attachments/` beside its checkouts and never
  inside a repository, on the machine the terminal runs on — the remote one for a remote
  workspace, so the path works for the program that reads it. A name that is taken gets a number
  (`shot-1.png`); a clipboard image is named `paste-<date>-<time>.png`. Nothing is pruned while
  the change is open; the files travel with the change into the archive.
- Programs can show images, as kitty graphics.
  Every pane is started with `PI_IMAGE_PROTOCOL=kitty`, the one pi's fullscreen mode draws, unless
  a harness profile or your environment already sets it. Taking a terminal over, a size that another window changed, and opening Corvi again
  leave the images out until the program draws them again.
- Cmd/Ctrl-F finds in the terminal: `Enter` and Shift-Enter go to the next and the previous one, **Aa** minds
  capitals, and `Escape` goes back to the shell. Cmd/Ctrl +/-/0 changes the
  [text size](interface.md#text-size), as does the right-click menu, and a click on a link
  opens it as Settings → Window says ([Links](interface.md#links)). The font itself, and the Nerd Fonts icons programs print, are described under
  [Monospace font](interface.md#monospace-font).

## Attention notifications

An agent going from working to waiting notifies you, unless you are looking at that window. One that
needs your input reads "Needs your input: …" with the usual sound; one whose turn is done shows its
answer with a quieter sound. Claude Code, opencode and agy say which it is; pi says when its turn is
done. A subagent never notifies: it waits for its orchestrator, not for you. A remote change's
notification names its server. Notifications need an open window, or
[the Android app](install.md#on-an-android-phone), which notifies you while you are away from the computer.

**Settings → Notifications** says, per kind of [event](interface.md#events) and per workspace, how it
tells you: not at all, with a message inside Corvi, or with a desktop notification, silent or with
sound. An agent that needs your input, an agent that asks a [question](interface.md#questions), an agent
that is done, a script that ended and a [schedule](interface.md#schedules) that needs your approval notify with
sound unless you say otherwise, a scheduled run that failed without one; every other kind is off.
A remote workspace's own server decides for its events. **Play a sound** turns all sound off at once.

## Power down when done

Arm a machine to power itself off once no agent on it is working: the power icon in the navigation
column's bottom row lists this machine and any remote workspaces, each with the agents it reports. Check
that the agents you started are listed before arming: one without a reporter is invisible here.

Only a **working** agent or subagent blocks the power-off. A waiting or finished agent does not, and
neither does a plain command such as a build. For the first minute after Corvi's server starts, an agent it
has not heard from yet counts as working.

Once the machine is quiet a 60-second countdown starts, and an agent that starts working cancels it
until the machine is quiet again. **Disarm** stops it. The machine's own server runs the countdown, and
exiting Corvi stops its server and disarms. A remote machine powers
off on *its* own agents. A machine whose state cannot be read cannot be armed.

If the power command fails, the dialog shows the reason and the machine is disarmed, not retried. On
macOS the first power-off may ask permission for System Events; approve it, or the command does not run.

## Troubleshooting and safety

A blank terminal whose session is alive points to the connection or the rendering, not to lost shells:
the pane's own state says which. Check Corvi's log. The terminal host's
socket is `host.sock` in the state directory (`$XDG_STATE_HOME/corvi`), with the window registry
`terminal-windows.json` beside it. What the host itself has to say, such as why it did not start, is in
`host.sock.log` there.

`Ctrl-S` stops a program's output until `Ctrl-Q`, where a shell has not turned that off.

## New terminal

The `+` tab (and its leader key) opens one dialog for every new terminal. `1` or `Enter` starts a
**Shell** with the change's user harness profile in its environment; `2` or `↓` then `Enter`
starts the program directly — pi, opencode, Claude Code or agy — in a new window named after the harness profile. The
dialog remembers the last
directory and profile you chose. The directory list always offers the **current pane's** directory
(the default), the **change root**, and each checkout as distinct choices; the profile list names
the change's default and is disabled while Shell is selected, because a shell always uses the
change's user harness profile. The dialog owns its keys while it is open: `Esc` closes it. Opened from its
leader key it shows those keys beside the choices and in its footer; opened with the pointer it
does not, because a key hint there is a second set of instructions for a choice already being
made. Every tab carries the harness profile it runs under.

### Resuming a session

Below the form, **Resume a session** lists the sessions an agent ran in this change that its harness
can still resume — pi, Claude Code and opencode sessions whose working directory is the change root
or one of its checkouts, newest first, each with its title (or "Untitled session"), its harness,
where it ran, and how long ago it last changed. Subagents' sessions are not listed: a subagent
resumes its own. agy cannot resume a session by id, so its sessions are not offered.

**New session**, the default, starts the harness as above. Picking a session switches to
**Harness profile**, opens the window in the directory the session ran in, and picks a profile of
the session's program: yours when it runs that program, else the change's default when it does,
else the program itself. Profiles of other programs are disabled while a session is
picked. **Resume session** (or a double-click on the session) opens the window with
`pi --session`, `claude --resume` or `opencode --session`. The list's arrow keys move the pick.

A session that is already open in one of the change's windows says so (**open in** and the window's
name). Picking it offers **Switch to window** instead, which shows that window and starts nothing, so
one session is not open twice. To start it anew, close that window first. Corvi knows a session is open
from the agent's reporter: one opened outside this change's windows is not marked, nor is an opencode
session you picked inside opencode until you prompt it.
