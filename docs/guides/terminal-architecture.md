# Terminal architecture

A pty **host** owns the shells, the server owns a **window registry** and a headless **screen** per
session, and the page's xterm renders that screen. This guide says how the pieces fit; each file's
header comment says how it works.

## The three roles

| Role | Process | Owns |
| --- | --- | --- |
| Page | Electron/Chromium renderer | The rendering: xterm buffer, scrollback, selection, context menu, find, links, reconnect |
| Server | `apps/server/src/server.ts` (Node) | The product: change ↔ window ↔ session registry, the screen per session, labels, agent status, notifications, HTTP/WS |
| Host | `packages/terminal-host/host/` ([Blood](../principles/decisions/terminal-host-in-blood.decision.md), detached) | The ptys: session lifetime, byte replay, exit state, idle shutdown |

```
  page                                    server                                terminal host
  ────                                    ──────                                ─────────────
  TerminalPane ──WS──► routes.ts ──► session.ts hub ──► host-connection ──unix──► host.blood ──► ptys
  WindowTabs   ◄──── windows.ts + registry.ts (window ↔ session ↔ change)         sessions + replay
  renderer     ◄──── session.ts hub ◄── screen.ts (headless xterm)               incarnation + seq
                                          └────► snapshots.ts (persisted store)
  status view  ◄──── status.ts ◄── corvi status ◄── integrations/*                OSC status parse
  SubagentsCard◄──── subagents/server/instances.ts (a subagent is a host session)
```

| Where | What |
| --- | --- |
| `packages/terminal-host/` | The host process (`host/`), and the server's end of its socket (`src/node/host-client.ts`). |
| `packages/terminals/src/node/server/` | The session bridge: what a page's socket needs from a host session. It knows sessions by id, not windows or changes; the application passes those answers in. |
| `apps/server/src/terminals/` | Windows, owners, agent status, presentation and the routes (`routes.ts`) |
| `packages/ui-terminal/src/` | The pane. What it needs from the page comes in as props. |
| `packages/ui-corvi/src/terminals/client/` | The tab strip and the dialogs. `ChangeView.tsx` and `ProjectView.tsx` mount the pane through the terminal slot, which `apps/web/src/main.tsx` fills. |

## The host

- It knows session ids, not changes. Metadata (`change`, `window`, `subagentId`) is opaque to it and
  is how the server finds its windows again after a restart. `change` holds the window's owner key
  (`owner.ts`): a change's id, or `project/<workspace>/<project>`.
- Every open of an id gets a new **incarnation**. Status, screens and offsets are keyed by
  `(sessionId, incarnation)`, so a reused id never inherits from its predecessor.
- The build id is a hash of the host's sources, not a commit id: a change that does not touch the host
  does not ask for a restart. `bun run build:host` puts the program in a directory of that name.
- Output is never dropped. A slow reader makes the host pause the pty that is printing, and a
  server whose parser falls behind stops reading from the host, so the program waits.
- An exit is reported when the session's own program ends, with its last output before it, also while a
  background job still holds the terminal.
- A program that cannot be started is a session that ended with exit code 1 and says why in its output.

## The session bridge

- One host attach per session, from window open until the session ends, whether or not a page is
  looking. A page gets a serialized snapshot and then the live bytes. Both count the columns of a character
  alike ([terminal-widths](../principles/decisions/terminal-widths.decision.md)): a full line would wrap differently otherwise.
- Server→page control is `snapshot` (the replay), `reset` (an empty screen), `exit` (the session
  ended) and `detached` (another page took over); the page sends keystrokes and `resize`.
- One live page per session: a newer attach supersedes the older.
- A page that falls too far behind is closed, so it reconnects to a fresh snapshot.
- A gap in the host's ring is the only reason to ask the program to repaint. The snapshot never
  waits for it. Why, and what a warm screen costs:
  [server-owned screen](../principles/decisions/server-owned-screen.decision.md).

## Windows

- A **window** is an opaque id holding an ordered list of **panes** (host session ids) and an active
  one. The page renders only the active pane; showing a split side by side is still to be built.
- `label` marks a window as a script run; `title` is the name the user gave. They are separate so a
  named shell is still an idle shell.
- A window is created only by an explicit open: the `+` dialog, a split, a harness window, or the one
  a script run opens for a change that has none. Attaching never creates one.
- A background window's dot (`output-marks.ts`) is counted from the host's `lastSeq`. An agent's output
  does not count.
- A pane the user closed is tombstoned, so a pty that outlives the kill cannot bring it back.
- A window belongs to a change or to a project. One of a project's can be its standing agent's, marked in the
  metadata of its session (`standing`). `window-env.ts` gives its panes the environment of that role, and the routes under
  `/api/changes/<id>/terminal` and `/api/projects/<id>/terminal` do the same for either.
- The page lists a project's windows beside the changes', under the project's owner key
  (`projectWindowsKey`).

## Agent status

A reporter in a pane reads `CORVI_SESSION_ID`/`CORVI_SESSION_INCARNATION` from its environment and
runs `corvi status working|waiting|clear …`, which posts to `/api/terminals/status`. The CLI is the
channel because every harness can run a command. The server keeps the status in memory and clears it
on exit: it is a live fact, not state worth persisting. An OSC 1337 sequence parsed by the host is the
fallback. The facts themselves are in
[the manual](../manual/terminals.md#agent-status-and-the-reporter-protocol).

## Subagents

A subagent is a host session in its own directory, with `subagentId` in its metadata and
`CORVI_SUBAGENT_ID` in its environment. Each harness's launch resumes the same conversation
(`integrations/<harness>/harness`). pi and opencode fetch messages and return replies through a relay
inside them (`corvi subagent next`/`turn`). claude and agy have no way in: the server types each
message into the pane, and their `Stop` hook calls `turn`.

## Power down when agents are done

`apps/server/src/power/` runs on every machine for itself: the local server arms itself and sends the
command to the selected remote servers. The dialog and the monitor read one server-computed list, so
the dialog shows exactly what the power-off waits on. A failed read skips the tick; it never counts as
"no agents". The state is in server memory, so a restart disarms, and for a short while after one
(`restart-grace.ts`) an agent not heard from yet counts as working.

## Invariants

- The host owns sessions; the server owns windows, changes and the screen; the page renders it. No
  layer reaches across.
- Detaching, hiding a pane, or restarting the server never kills a shell; completing or cancelling
  a change does. A host restart kills every shell in it, so only the user asks for one.
- The pty size matches the grid the page shows. The exception is the one-column shrink while asking
  for a repaint.
- The pane's connection status is an overlay, not a layout row, so socket state cannot change the
  grid between the connect and its snapshot.

## Known limitations

- A resumed screen has the same text and known modes, not every parser state. A program that hid its
  cursor shows one again until its next redraw, because the serializer does not record it.
- Images and links are not in a snapshot. The page keeps kitty uploads across its own reattaches
  ([the xterm.js beta](../principles/decisions/xterm-beta.decision.md)).
- A stored screen seeded into a window of another size reflows.
- The total-size cap evicts by when a screen was last saved, so a quiet live screen can go before a
  busy one.
- Children that ignore HUP or are `setsid`/`nohup`'d survive a host SIGKILL.
- The status channel has no server-side expiry: a reporter that dies mid-turn leaves `working` until
  the session exits.
- Any process in a pty can report status for its own session. A per-window token is the extension
  point for a server that is not local.
