# Architecture

What Corvi consists of, and which part may use which. The
[design principles and decisions](../principles/README.md) say why.

## The programs

| Program | What it is | Source |
| --- | --- | --- |
| `corvi-window` | The app that the user opens. It starts the server beside it, and starts it again after a crash. On Windows the programs end in `.exe`. | `apps/window` |
| `corvi` | The server (`corvi serve`), the command line, the MCP server for agents (`corvi mcp`) and the hooks of Claude Code and Antigravity | `apps/server` |
| `corvi-terminal-host` | Owns the terminals, and outlives the server | `packages/terminal-host` |
| `whisper-stream` | Turns speech into text. Optional: set up from Settings, from the phone or by `bun run voice:setup` | `apps/server/speech` |
| The Android app | A client over Tailscale | `apps/android` |

They are written in [Blood](writing-blood.md). An installed Corvi needs neither Bun nor Node.

TypeScript on Bun is only for what surrounds them: the builds and installers (`apps/*/src`, `packages/blood`), the scripts,
the tests, and what runs inside pi and opencode, which load TypeScript (`integrations/pi`, `integrations/opencode`).

The window, the phone, the command line and other Corvis all use the same HTTP API with its events and WebSockets. The
server does not know which of them asks.

## The packages

A subject has one package, which owns its rules, its files on disk and what is running of it. A package can use another
only when its `package.blood` names it, and only what is `pub` there. The compiler refuses anything else, and also what a
package may do with the computer (`caps`): nothing else checks it. Packages of one workspace can share code, so the server,
the window and the phone app are in one: `apps/workspace.blood`.

### The server

[Its notes](../../apps/server/AGENTS.md) say what each package is for. From the bottom to the top:

| Layer | Packages |
| --- | --- |
| Knows nothing of Corvi | `web` (HTTP and WebSockets), `tls`, and `apps/text` (`corvi_text`), JSON and YAML as text |
| What all of it uses | `base`, `settings`, `calls`, and `apps/api` (`corvi_api`), the types of the API |
| Shared with the window | `apps/places` (`corvi_places`), where Corvi's folders are and which servers run, and `apps/flow` (`corvi_flow`), the rules and the files of a workflow, and how one file names another |
| Subjects | `changes`, `git`, `projects`, `configuration`, `files`, `terminals`, `harnesses`, `questions`, `feedback`, `trackers`, `event-log`, `devices`, `remotes`, `tailscale`, `power`, `voice`, `updates`, `migrations` |
| Subjects made of others | `scripts`, `change-workflow`, `subagents`, `orchestrator`, `schedules`, `insights`, `history` |
| Other ways in | `command-line`, `hooks` |
| The program | `server`: every address and who answers it, and what starts and stops with the server |

- `apps/glass` is what the window and the phone app share: how a terminal is seen that is larger than its room.
- `apps/api`, `apps/text`, `apps/flow` and `apps/places` belong to neither the server nor the window, and both use them. Only
  `places` does I/O: it reads which servers run.
- A subject that needs something of one above it, declares a service for it, and the program provides that. So
  `change-workflow` starts agents through its own `Agents`, which `harnesses` fulfils.
- What several subjects do together, such as completing a change, is in `server`.
- What differs per harness is a `match` on its name in `harnesses`, and nowhere else. The same goes for GitHub, Jira and
  Azure DevOps in `trackers`. They are not plug-ins: there is no loader, and no registry.
- Git stays git. There is no general version control, and no general issue tracker behind which providers hide.

### The window

[Its notes](../../apps/window/AGENTS.md) have its nine packages. `core` is what only it knows and decides, without drawing
or I/O; the others draw. What the server knows too is in `apps/text`, `apps/flow` and `apps/places`. The phone app has the same icons, of
`icons`, and the same colours, sky and raven, of `theme`.

## The API

`apps/api/shapes.json` has the shape of every request and answer. The tests of the server hold all that it says to that
file, so a change of the API starts there ([API design](api-design.md)). The server, the window and the phone app use the
same types for it: `corvi_api` in `apps/api`, and in `apps/api/phone` those that the phone uses too.

News that the server sends by itself says what changed, not how: a client then reads that again.

## Remote access and remote workspaces

The server only listens on this computer. **Remote access** is a second port, also local, that `tailscale serve` publishes
on the tailnet. The port decides what is trusted, never the address of who asks, since through Tailscale all of them come
from `127.0.0.1`:

- The local port asks for no token. It answers to this computer's own names only, and to no other website.
- The published port wants the token of a paired device with every request, but for the pairing itself.

A workspace is **local**, or **remote**: on another server, with a device token. A client asks everything of its own
server. For a remote workspace it uses `/remote/<source>/…`, which the server passes on with the token, WebSockets
and events included. The token never reaches the client. Two servers can give a change the same id, so a client knows
one by its source and its id.

The server follows the events of each remote one, and that tells whether it can be reached (`apps/server/remotes`):

- Silence for too long is what makes it unavailable, never how long a request takes.
- One failed request makes nothing unavailable; it only asks for another look.
- An answer that has begun may take as long as it needs, but is broken off when nothing more of it comes for as long as the
  events that the server follows may be silent. A client can tell that it is not whole. A stream of events that a client
  follows is not broken off: how often it speaks is its own to say.
- A write that failed is never kept, repeated or sent later.
- A client is bound to one target. What was meant for an earlier address or workspace is refused, not sent to the new one.

## What lives how long

- The server ends with the window's program, which goes on in the tray when the window is closed. Terminals do not end: the terminal host keeps them, and the next server finds them again
  ([terminal architecture](terminal-architecture.md)).
- A client that lets go of a terminal ends nothing in it.
- A conversation with an agent has an identity of its own. Looking at a terminal again, starting a program again and going
  on with a conversation are three things, also where one button does all of them.
- A subject belongs to the server that made it: its state is made at the start, given to the thread of each request, and
  released at the end. Nothing is made because a file was loaded.
- The environment and the accounts are those of the workspace that is asked about, never of the one that was looked at
  last. What is remembered has the workspace in its key.

## Outside `apps`

| Where | What |
| --- | --- |
| `packages/blood` | Gets the one version of the compiler, and runs it |
| `packages/terminal-host` | The terminal host in `host/`, and a TypeScript client of it for tests |
| `packages/test-support` | What tests share |
| `integrations/<agent>` | What an agent loads: a plugin or an extension. It calls `corvi`, and shares no code with it |
| `tests/server` | What a Corvi server has to do, seen from the outside |
| `tests/scripts` | The tests of `scripts/` |

`apps/desktop` installs the app. An installed Corvi updates itself with the commands of the new version, so these keep
their place and arguments: `bun install`, `bun run app:install`, `bun run app:try [--build]`, `apps/desktop/src/install.ts install --in-place
<bundle>`, `scripts/extension.ts install:<agent>` and `apps/android/src/build.ts`.
