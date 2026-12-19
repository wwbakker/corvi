# Terminal architecture

Corvi does not use tmux. A pty **host** owns the shells, the server owns a **window registry** and
a headless **screen** per session, and the page's xterm renders that screen. This guide is the map
of those pieces, their contracts and how a byte travels between them. It is the current state, not
a proposal.

## The three roles

| Role | Process | Owns |
| --- | --- | --- |
| Page | Electron/Chromium renderer | The rendering: xterm buffer, scrollback, selection, context menu, find, links, reconnect |
| Server | `apps/server/src/server.ts` (Node) | The product: change ↔ window ↔ session registry, the screen per session, labels, agent status, notifications, HTTP/WS |
| Host | `packages/terminals/src/node/host/main.ts` (Node, detached) | The ptys: session lifetime, byte replay, exit state, idle shutdown |

The host survives the server and the app; the page reconnects to a surviving shell.

```
  page                                    server                                terminal host
  ────                                    ──────                                ─────────────
  TerminalPane ──WS──► routes.ts ──► session.ts hub ──► host-connection ──unix──► host.ts ──► node-pty
  WindowTabs   ◄──── windows.ts + registry.ts (window ↔ session ↔ change)         sessions + replay
  renderer     ◄──── session.ts hub ◄── screen.ts (headless xterm)               incarnation + seq
                                          └────► snapshots.ts (persisted store)
  status view  ◄──── status.ts ◄── corvi status ◄── integrations/*                OSC status parse
  SubagentsCard◄──── subagents/server/instances.ts (a subagent is a host session)
```

## The terminal host — `packages/terminals/src/node/`

The host process runs from `host/`; the server's end of the socket sits beside it, outside that
folder, because the host never imports it.

- `host/main.ts` — the process boundary: argv (`--socket`, `--checkout`, `--build-id`), signals, and
  the `onClosed` exit. Run under Node (`node …/main.ts`); Bun never delivers pty output.
- `host/host.ts` — the daemon. A Unix socket with a 0600 token, a pid record and an owner record
  (checkout + build id), written only after `listen`. Sessions are keyed by a product id and hold
  the pty, an incarnation, byte `seq` offsets, a **4 MiB** replay buffer (per live session,
  overridable with `CORVI_HOST_REPLAY_BYTES` for tests), exit code/signal, status, and
  `cwd`/`createdAt`. A client that has more than 1 MiB waiting on its socket pauses the pty that is
  printing until the socket drains. Idle shutdown when no client is connected and no session is alive.
- `host-client.ts` — the server-side `ensureHost` (spawn or adopt) with an exclusive lock, and
  `HostClient` (`open/attach/write/resize/kill/list/info/shutdown`). A host whose identity differs
  is **adopted** and reported, not replaced: checkout and build are provenance, `protocol` is the
  compatibility contract, and replacing a host ends every pty inside it. A transient failure is
  retried, never signalled. `restartHost` is the only path that retires a host on purpose, and its
  one caller is the user.
- `host-identity.ts` — what a host is (checkout, build, protocol), the pure comparison, and the
  build id: a content hash of the modules the host process runs — `host/main.ts` and everything it
  imports, followed through relative and `@corvi/*` imports. A hash rather than a commit id,
  because the host runs from source, so a docs-only update does not ask for a restart the way a
  host change does; and the import closure rather than a list, so a module the host starts
  importing is covered without anyone remembering to add it. A change to `host-client.ts` or the
  server does not change it.
- `host/jobs.ts` — the foreground job sampler; `osc.ts` — OSC-1337 status parsing;
  `../protocol.ts` (`@corvi/terminals/protocol`) — the request grammar and shared shapes.
- `GET /api/orchestrator/pane/screen?workspace&lines` — what the orchestrator's pane shows, as text.
- `GET /api/orchestrator/:workspace/terminal/socket?cols&rows&session`
  (`apps/server/src/orchestrator/routes.ts`) — the same socket for the orchestrator's pane, beside
  `GET|POST|DELETE /api/orchestrator/pane?workspace=` (read, start, stop).

Its contract: it knows session ids, not changes. Metadata (`change`, `window`, `subagentId`) is
opaque to it and is how the server re-associates windows after a restart. `change` holds the
window's owner key (`owner.ts`): a change's id, or `orchestrator/<workspace>`.

## The session bridge — `packages/terminals/src/node/server/`

What a page's socket needs from a host session, and nothing about windows or changes: it knows
host sessions by id. Which session a page means, and whether a window keeps its screen after its
session ends, are the application's answers, passed in (`apps/server/src/terminals/server/window-session.ts`
composes them). So this half can be tested against a real host without the Corvi server
(`packages/terminals/test/hub.test.ts`).

- `host-connection.ts` — one `HostClient` for the server, re-ensured when the host dies, plus the restart the
  user asks for.
- `session.ts` — the WebSocket bridge and hub. The screen is **warm for the life of its session**:
  one host attach from window open, whether or not a page is looking, and no timed release. It
  seeds from the store, feeds every host byte to the headless screen, and serves a page the
  serialized snapshot and then the live bytes. Dirty screens are written on a 5 s cadence and on
  shutdown. It coalesces host output per event-loop turn into one screen write and one socket send,
  and re-syncs a page that falls too far behind rather than buffering it without bound. When its own
  parser falls behind (more than 1 MiB received and not yet on the screen), it stops reading from
  the host until it has caught up, and the host's pause above makes the program wait: output is
  never dropped, and neither process holds a flood in memory. One live
  page per session: a newer attach supersedes the older one, which is told `detached` — the
  terminal is open elsewhere and can be taken back — where a real session end is `exit`.
  Server→page control is `snapshot` (the replay), `reset` (an empty screen), `exit` (final) and
  `detached` (superseded); the page sends binary keystrokes and `resize`. It resizes the pty and the
  screen to the page's grid on attach, and detaching never kills the shell.
  A host-ring gap (`reply.truncated`) is the only reason to reprint: the jiggle is issued after the
  snapshot and hold drain, streams its bytes to the page, and never gates the view on output
  going quiet. It is best-effort, not a repair guarantee. If the host connection dies, the sweep
  persists the last screen, tells attached pages the session ended, and reaps the hub unless a
  kept-open window still needs its frozen screen (the application says which, as `KeptOpen`,
  when it creates a screen). `CORVI_TERMINAL_TRACE=1` adds attach/serve/
  reprint timings and a periodic per-hub size/cadence line.
- `screen.ts` — the headless screen: a `@xterm/headless` terminal per `(sessionId, incarnation)`
  at the page's grid with 5,000 rows of scrollback, the serialize addon, a monotonic applied host
  offset, `seed(data, offset)` for a stored screen, and a 1 MiB serialization trim.
- `readScreen` (`session.ts`) — a screen as text, for a caller that is not a page. It reads the warm
  screen without subscribing, resizing or reprinting. A live session with no screen yet (no page since
  a server restart) gets one at the grid stored with its snapshot: the host does not report a grid.
- `ended-screens.ts` — the last text of the 64 sessions that ended last, in memory only. It is taken
  after the final bytes have been parsed, and the screen is disposed then.
- `snapshots.ts` — the persisted server screens and their grid, keyed by `(sessionId, incarnation)`, 1 MiB each,
  loaded on start and pruned to live + kept incarnations.
- `hub.ts`, `hub-stats.ts`, `screen-persistence.ts`, `session-log.ts`, `terminal-socket.ts` — the
  hub's state and counters, the persistence sweep, the trace log, and the socket protocol.

## The windows — `apps/server/src/terminals/server/`

- `window-session.ts` — a page's socket for a window: resolves the pane the page named (or the
  active window's active pane) and opens the bridge's session on it.
- `pane-screen.ts` — which session a text read means: a window, a pane or a subagent of the owner, the
  live one or else the one that ended last.
- `hostStatus.ts` — what the running host is versus what this server would have started, read from
  the owner record (`GET /api/terminals/host`); it asks the host how many sessions it holds only
  while the answer is `stale`, because that count is what the restart warning is about.
- `registry.ts` + `windows.ts` — the persisted registry (`stateDir()/terminal-windows.json`): a
  **window** is an opaque id holding an ordered list of **panes** (host session ids) and an active
  pane, plus a label, a user-given title, the active flag, order and activity (`output-marks.ts`: a background window printed
  since you left it, counted from the host's `lastSeq`; an agent's output does not count). `label` marks a window
  as a script run (`@corvi_command` publishes it); `title` is the name the user gave from the tab,
  deliberately separate so a named shell is still an idle shell. `rebuild` merges the live host
  sessions into the saved records — it adopts a live pane whose metadata names an existing window (a
  split that crashed before its record was saved), and a pane the user closed is tombstoned so a pty
  that outlives the kill cannot resurrect the window. A restart keeps labels, titles and order;
  `new`/`select`/`move`/`rename`/`close` and `split`/`close-pane`/`focus-pane` mutate it, and opening a pane
  creates its screen. This is what the tab strip and navigation read; the page still renders one
  pane per window until 5b composes the grid. A window is created only by an explicit open — the
  `+` dialog, a split, a harness window, or the one a script run opens for a change that has none
  (`ensureActiveHostWindow`); attaching never creates one. Every creation announces the `windows`
  event from `openHostWindow`/`splitPaneAsync`, so a window that comes and goes between two of the
  watcher's looks is still heard.
- `owner.ts` — who a window belongs to, by role: `{ role: "change", changeId }` or
  `{ role: "orchestrator", workspace }` (the feedback orchestrator's one window, which no change
  owns). Every window function takes the owner; the registry file and the host's metadata hold its
  key, a change's id or `orchestrator/<workspace>` (no change id holds a `/`), so records written
  before owners existed read unchanged. The pane's environment follows the role (`window-env.ts`:
  `CORVI_CHANGE_ID` and `CORVI_CHANGE_DIR`, or `CORVI_ORCHESTRATOR_WORKSPACE`), and the sweep of
  records whose change is gone leaves an orchestrator's alone. `GET /api/terminals` lists changes
  only.
- `status.ts` — the agent-status store: `working`/`waiting`/`clear`, validated, incarnation-keyed,
  cleared when the session exits.
- `run-sessions.ts` — host-backed script and prompt delivery (open a window running a command,
  bracketed paste, submit).
- `typing.ts` — a subagent whose harness has no relay inside (claude, agy) gets each message typed into its
  pane: a paste, then the return.
- `presenter.ts` — merges registry windows + status into the `PresentedWindow` shape, using the
  real agent/command presenters; a user-given title is the label those presenters do not override.

## Routes — `apps/server/src/terminals/routes.ts`

- `GET /api/changes/:id/terminal/socket?cols&rows&session` — the pane's WebSocket. `session` names
  the pane session to attach; absent means the active window's active pane.
- `GET /api/changes/:id/terminal` — the socket URL and why a terminal cannot start.
- `GET /api/changes/:id/terminal/windows`, `POST` actions `new`/`select`/`move`/`split`/`close`/`close-pane`/
  `focus-pane`/`rename`, `GET /api/terminals`. `select` names its window by id; `move` is the one
  positional action, because a dragged tab is a position.
- `GET /api/changes/:id/terminal/screen?window|pane&lines` and
  `GET /api/changes/:id/subagents/:subagent/screen?lines` — what a pane shows, as text.
- `POST /api/terminals/status` — the agent-status channel.

## The pane — `packages/ui-terminal/src/`

- `TerminalPane.tsx` — xterm renders the server's screen: real scrollback and scrollbar, native
  selection, a page context menu, find, links, font chords, clipboard chords (Ctrl+Shift, Cmd/Super,
  Ctrl/Shift+Insert), the WS protocol and a bounded reconnect. It replays the `snapshot`/`reset`
  frame and streams the binary output after it; it sends only input and `resize`. Its
  starting/connecting/reconnecting status is an absolute overlay, not a layout row, so socket
  state cannot change the grid between the connect and its snapshot. What it needs from the page
  around it comes in as props: the socket URL and session, where a dropped file is stored
  (`attach`), and the page's fonts and preferences (`page.ts`).
- `useTerminalUploads.ts` / `payload.ts` / `TerminalOverlays.tsx` — drops and pastes, and what the
  pane says over the screen; `kittyImages.ts` keeps a session's kitty uploads across a reattach;
  `CheatSheet.tsx` is the key reference.

The pane has a test page of its own (`packages/ui-terminal/test/page/`): a Node server drives the
real host and session bridge, without the Corvi server, and `test/pane.test.ts` drives the pane
there in a browser.

## The page — `packages/ui-corvi/src/terminals/client/`

- `WindowTabs.tsx` — the tab strip; `NewTerminalDialog.tsx` / `SelectTerminalDialog.tsx` — opening
  and choosing a window; `hostRestart.ts` / `HostRestartDialog.tsx` — a host from an older build.

App state lives in `packages/ui-corvi/src/app-root/state.ts` (`useWindows`, `useTerminal`); `ChangeView.tsx`
mounts the pane through the terminal slot (`packages/ui-corvi/src/terminalSlot.ts`), with the active
window's focused pane id, the change's attachment upload and `app-root/terminalPage.ts` (the app's
mono font stack, icon font and cookie preferences). `apps/web/src/main.tsx` fills the slot with
`ui-terminal`'s `TerminalPane` and `CheatSheet`, and keeps the kitty image shelf around the app.

## Agent status

A reporter in a pane reads `CORVI_SESSION_ID`/`CORVI_SESSION_INCARNATION` from its environment and
runs `corvi status working|waiting|clear [--name|--session-name|--message]`. The CLI posts to
`/api/terminals/status` through `@corvi/client`; the server validates, keys by incarnation, and
clears on exit. The presenter and `watch.ts` notifications read the store. OSC-1337 remains a
host-side fallback. Reporter code lives in `integrations/pi`, `integrations/opencode`,
`integrations/claude` and `integrations/antigravity`.

## Subagents

`apps/server/src/subagents/server/instances.ts` opens a subagent as a host session: cwd is the
subagent's own directory (which, with the harness's pinned `--session-id`/`--session`, is what
resumes the same harness session; claude resumes a UUID made from the subagent, or makes the
session when there is none, and agy continues its directory's latest conversation), metadata
carries `subagentId`, and the env carries `CORVI_SUBAGENT_ID`. The relay is `corvi subagent
next`/`turn` (for claude and agy, the server types each message and their `Stop` hook calls
`turn`); the orchestrator drives it with
`corvi subagent create|send|wait|result|open|close`, and the dashboard's `SubagentsCard.tsx` lists a
change's instances through `client.subagents` so a closed one can be reopened from the page.

## Power down when agents are done

`apps/server/src/power/` arms a machine to shut down once no agent on it is working. Every machine
owns its own arm state: the local server arms itself, fans the command out to the selected remote
servers with each workspace's device token, and serves `GET /api/power` plus the arm/disarm
routes. A server-owned fiber ticks once a second (a disarmed tick reads nothing) and runs a
60-second countdown, which `CORVI_POWER_COUNTDOWN_MS` overrides (`0` fires on the next quiet
tick). The control and the monitor read one server-computed list (`agentStates`), so
the dialog shows exactly what the power-off waits on; within the restart grace
(`terminals/server/restart-grace.ts`) it counts an agent not heard from as working; the agent and change reads are strict — a
failed read skips the tick and is never "no agents". The state lives in server memory, and a
change to it is announced as the `power` event (a remote's arrives under the `source` envelope),
so an open page refetches `GET /api/power`.

## Scripts and prompts

`packages/scripts-and-prompts/src/deliver.ts` gets a host-backed `RunSessions`: a new run opens a window
running the script's command, the prompt is a bracketed write, submit is Enter, and `keepOpen`/
`notify` ride on the window record so a finished command freezes over its output. A run with
`notify: true` and `keepOpen: false` is kept only when it fails (`"on-failure"`); a successful one
leaves the list, and the watcher announces its end from the dead session the host retains. A run
with `notify: "on-failure"` is kept the same way, but its success is not announced (the session
carries no `announceEnd`), and its kept window wants you only for a nonzero exit code
(`@corvi_notify` is `failure`).

## Invariants

- The host owns sessions; the server owns windows/changes and the screen; the page renders it. No
  layer reaches across.
- A window id is opaque; a window holds one or more panes, each a host session identified by
  `(id, incarnation)`.
- Detaching, hiding a pane, or restarting the server never kills a shell; completing or cancelling
  a change does. A host restart kills every shell in it, so only the user asks for one — the icon in
  the navigation column's bottom row, offered while the running host is not the one this server
  would have started (another checkout, or another build). Nothing replaces a host by itself,
  whatever it holds.
- The pty size matches the grid the page shows in steady state — a window created before its page
  opens is resized on attach. The exception is the one-column shrink during a gap reprint; the
  grow restores the latest grid.

## Deliberate trades

- The server's snapshot carries the modes the shell asked for (the serialize addon emits bracketed
  paste) and always shows the cursor (`\e[?25h`), so the page resets into the replay and a
  cursor-hiding TUI shows a cursor again until its next redraw. The alternative — trusting a replay
  to carry DECTCEM — never works (the serializer does not emit it), and a plain shell after pi would
  have no cursor at all.
- A stored screen is seeded into the server's headless terminal even when the host's ring has
  evicted past its offset (the gap policy in
  [server-owned screen state](../principles/decisions/server-owned-screen.decision.md)): the deep history is kept and
  the ring's incremental bytes land on top. A gap triggers a best-effort background reprint after
  the snapshot; a TUI that does not repaint on `SIGWINCH` can still look scrambled until its next
  full paint. The missing span between the stored offset and the ring's oldest byte is unbounded;
  only the misapplied ring tail is bounded by the 4 MiB ring. The alternative — drop the seed and
  reset to a clean ring tail — is worth revisiting now that the reprint is measured, but it is not
  changed here because it would forfeit the deep history.
- Warm screens spend memory, not a fixed CPU grace. The measured estimate is ~6.5–7 MiB/screen,
  server RSS growth is ~8–10 MiB/screen while scrollback fills, and the host's replay ring adds up
  to N × 4 MiB plus pty processes. The follow-up cap trigger reads the trace's summed `estBytes`;
  above ~256 MiB release the least-recently-viewed unattended screen after persisting it. At ~6.5–7
  MiB/screen that is ~36–40 screens; ~30 is the ~9 MiB measured-RSS gloss, not the trigger metric.
  That fallback is lossy for a non-redrawing TUI, so it needs an active-turn probe first.
- Memory is not the only cost: the lockstep 5 s cadence serializes every due screen in one 250 ms
  tick (~18–20 ms each, ~0.6 s of event-loop block at ~30 screens) and rewrites the whole store
  synchronously; `/api/workspaces` p95 was 7 ms at 8 screens and 61 ms at 16. The follow-up should
  also stagger persists across ticks or use a longer cadence for unviewed screens.
- The gap reprint's old rationale — “pi re-emits its whole conversation, measured 8.7 MB” — is
  contradicted by the committed isolated probe: pi 1.0.3 startup and history and opencode 1.18.34
  startup emitted **0 host bytes** on the exact jiggle with unchanged screens; an earlier ad-hoc
  pi-history run once saw 29 B but did not reproduce. The active-turn case is unmeasured (no
  isolated credentials). The gap path is therefore best-effort, not a repair guarantee.
- Inline images (kitty graphics, SIXEL, iTerm2's OSC 1337 `File=`) are drawn by the page's xterm
  only (`@xterm/addon-image`). The server's headless screen parses them as sequences it ignores, so
  a snapshot carries no image and no rows the image advanced the page's cursor by; a reattach shows
  the text without them until the program repaints. Keeping image bytes per session to replay
  would put a store of megabytes behind every snapshot, well beyond its 1 MiB cap. The one
  exception lives in the page: kitty uploads are kept per session across its own reattaches, and a
  program that drew some is resized by a column and back so it places them again by id
  ([the xterm.js beta](../principles/decisions/xterm-beta.decision.md)).
- "Exact" resume is screen-content exact: the serializer restores the text and the modes it knows,
  not every parser state, and the stored offset can fall mid-escape.

## Known limitations

- Children that ignore HUP or are `setsid`/`nohup`'d survive a host SIGKILL (no cgroup supervision).
- The agent-status channel has no heartbeat: a reporter that dies mid-turn leaves `working` until
  the session exits.
- The screen is server-owned and persisted, but images and links are not covered, a stored screen
  seeded into a differently sized window reflows, and `savedAt` is not refreshed on liveness (a
  quiet live screen can be evicted before a churning one under the total-size cap).
- Warm unviewed screens are not capped in this change; the trace and `hubStats()` expose their
  estimated size for the cap follow-up above.
- The status/first-byte trust model equals tmux's: a per-window token is the remote extension point.
- A split window's panes exist server-side, each with its own host session and screen; the page
  renders only the active pane until 5b composes the grid.
