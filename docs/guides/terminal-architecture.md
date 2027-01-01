# Terminal architecture

A terminal **host** owns the shells. The server owns the **windows**, and keeps the **screen** of every terminal. A client
draws it. This guide says how the pieces fit; the comments at the head of each file say how it works.

## The three roles

| Role | Program | Owns |
| --- | --- | --- |
| Client | The window or the phone | What is drawn: the rows above the screen, selecting, finding, links, and connecting again |
| Server | `corvi serve` (`apps/server/terminals`) | Which windows a change has, the screen of each terminal, names, what agents say, and what it tells the user |
| Host | `corvi-terminal-host` (`packages/terminal-host/host`) | The terminals: their programs, the last that each printed, how it ended |

```
  client                        server (corvi_terminals)                 terminal host
  ──────                        ────────────────────────                 ─────────────
  terminal pane ──WebSocket──►  viewer ──► Wall: a screen per terminal ──socket──► a program per terminal
                ◄──────────────            └──► on disk, for the next server        and what it printed last
  tabs          ◄──── HTTP ───  Board: windows ◄── Lead: finds, starts and asks the host
  states        ◄── events ───  statuses ◄── `corvi status` ◄── integrations/*
```

`Lead`, `Board` and `Wall` have a lock each, taken in that order. `Office` is the three together, and `Terminals` the service
that the rest of the server uses. The panes are Blood's own `ui.terminal`, in `apps/window/terminal` and in
`apps/android/app/console.blood`; the server's screens are its `vt`, the same reading of what programs print.

## The host

- It knows session ids, not changes. Metadata (`change`, `window`, `subagentId`) is opaque to it and
  is how the server finds its windows again after a restart. `change` holds the window's owner key
  (`owner.blood`): a change's id, or `project/<workspace>/<project>`.
- Every open of an id gets a new **incarnation**. Status, screens and offsets are keyed by
  `(sessionId, incarnation)`, so a reused id never inherits from its predecessor.
- The build id is a hash of the host's sources, not a commit id: a change that does not touch the host
  does not ask for a restart. `bun run build:host` puts the program in a directory of that name.
- Output is never dropped. A slow reader makes the host pause the pty that is printing, and a
  server whose parser falls behind stops reading from the host, so the program waits.
- An exit is reported when the session's own program ends, with its last output before it, also while a
  background job still holds the terminal.
- A program that cannot be started is a session that ended with exit code 1 and says why in its output.

## The screen of a terminal

- The server follows a terminal from the first time somebody or something looks at it, until it ends. Each has a thread and a
  connection to the host of its own, so one that prints a lot holds up no other.
- A client gets what draws the screen, with up to 5,000 rows above it, and then the bytes that are printed. Both sides count
  the columns of a character alike ([terminal-widths](../principles/decisions/terminal-widths.decision.md)), or a full
  line would wrap differently.
- What the server sends besides bytes: `snapshot` (the screen), `reset` (an empty one), `exit` (the program ended) and
  `detached` (another client took over, and nothing else). A client sends bytes for what is typed, and `resize`.
- A connection that ends without `exit` or `detached` was lost, for instance because the server stopped or the host is gone.
  The client makes it again by itself.
- One client at a time has a terminal open. The last one that opens it gets it.
- A client that takes too little is waited for, and then let go: it comes back to the screen as it is then. Meanwhile the
  program waits, as in any terminal.
- A screen that changed is written down every few seconds and when the server stops. When the host lost a part of what was
  printed since, the program is asked to draw again, by a size that differs for a moment.

Why the server keeps it: [server-owned screen](../principles/decisions/server-owned-screen.decision.md).

## Windows

- A **window** is an id with an ordered list of **panes** (terminals of the host), of which one is active. Clients show the
  active one; showing them side by side is still to be built.
- `label` marks a window in which a script runs; `title` is the name that the user gave.
- A window is only made by opening one: by the user, for a harness, or for a script in a change that has none. Looking at a
  change opens nothing.
- The dot of a window in the background counts what its terminal printed since it was last shown. What an agent prints does
  not count.
- A pane that was closed is remembered as closed, so a program that takes long to end does not bring it back.
- A window belongs to a change or to a project. The addresses under `/api/changes/<id>/terminal` and `/api/projects/<id>/terminal` do
  the same for either.

## Agent status

A reporter in a pane reads `CORVI_SESSION_ID`/`CORVI_SESSION_INCARNATION` from its environment and
runs `corvi status working|waiting|clear …`, which posts to `/api/terminals/status`. The CLI is the
channel because every harness can run a command. The server keeps the status in memory and clears it
on exit: it is a live fact, not state worth persisting. An OSC 1337 sequence parsed by the host is the
fallback. The facts themselves are in
[the manual](../manual/terminals.md#agent-status-and-the-reporter-protocol).

## Subagents

A subagent is a terminal in a folder of its own, with `subagentId` in its metadata and `CORVI_SUBAGENT_ID` in its
environment. Starting it again goes on with the same conversation (`subagent_words` in
`apps/server/harnesses/src/commands.blood`). pi and opencode fetch their messages and give back replies themselves (`corvi
subagent next` and `turn`). claude and agy have no way in: the server types each message into the terminal, and their `Stop`
hook calls `turn`.

## Powering off when agents are done

Every computer does this for itself (`apps/server/power`): the local server is switched on, and sends the same to the remote
ones that the user chose. The dialog shows what the switch waits for, from the same list. When that cannot be read nothing
happens; it never counts as "no agents". The switch is in memory, so a server that starts again has it off, and for a short
while takes an agent that it did not hear of yet for one that works.

## What must stay true

- The host owns terminals, the server windows and screens, the client what is drawn. None reaches past the next.
- Letting go of a terminal, hiding it or stopping the server ends no shell. Completing or cancelling a change does. Ending the
  host ends every shell in it, so only the user asks for that.
- The size of a terminal is that of what the client shows.
- What a pane says about its connection lies over it, and never changes its size.

## Known limits

- A screen that was written down has the text and the known modes, and not all of what a program told the terminal. Images are
  not in it.
- A screen that is opened at another size is wrapped again.
- Children that ignore HUP, or run with `setsid` or `nohup`, outlive the host.
- A `working` is believed for a minute, and a reporter repeats it: one that dies in the middle is found out only then.
- Any program in a terminal can say something for that terminal. A token per window is where that would change.
