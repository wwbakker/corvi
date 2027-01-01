---
summary: "All of Corvi that runs is written in Blood: the window, the server with the command line, the terminal host and the phone app."
from:
  - id: joy-and-craft
    because: "It opens and answers sooner and uses a fraction of the memory of Electron and Node, and that is felt all day."
  - id: simplicity
    because: "One language and one interface: a page and a window beside each other were the same work twice."
  - id: innovation
    because: "The terminal host, the phone and a window had shown one by one that the language carries. Nobody but its few users depends on Corvi, so it can go all the way."
context: >
  Blood is young and changes with each release. It draws a whole interface natively on macOS, Linux and Android, and has a
  terminal of its own. Corvi is built from source on each computer. It was TypeScript, on Node and in Electron, with React
  and xterm.js, until 2026-12.
reviewed: 2026-12-28
---

| Decision | Reason and boundary |
| --- | --- |
| The server is a program beside the window, and not a part of it | The phone, the command line and other Corvis need it too, with the same API. A mistake in drawing does not end the server, and the other way around. |
| It ends with the program of the window | One thing to open and to exit. A window that is closed [stays in the tray](tray-over-d-bus.decision.md), and its server with it. Terminals [live on](terminal-host.decision.md). |
| One program is the server, the command line, the MCP server and the hooks of agents | One file to install, and all of it is of one version. A command starts in milliseconds. |
| There is no web page | Another computer opens a Corvi of its own on this one's workspaces, and the phone has an app. |
| There are no browser tabs | Links open in the user's browser. An agent that needs a browser has tools of its own for it. |
| TLS to others is the libcurl of the system | It is looked at by many and updated with the system. Blood's own is young. TLS towards Corvi is Tailscale's. |
| On Linux, helpers of the desktop do what Blood's toolkit does not: `notify-send`, `wl-paste`, `xdg-open`, `hyprctl`, `swaymsg` | Each is one program with one job, and only the Linux half needs them. |

## Measured

Both on a copy of the same files with 289 changes, on one Linux computer (2026-12-28), as the middle of four starts:

| | TypeScript and Electron | Blood |
| --- | --- | --- |
| Until the list of changes is shown | 2.6 s | 0.7 s |
| Memory of all processes | 590 MB | 170 MB |

These are first starts: `~/.cache` was empty each time, also of what the driver of the graphics card keeps there. The time is from the start of
the program until its picture stayed the same. The memory is the PSS of the window, the server and all else that Corvi started.

`bun run measure` measures Corvi in the same way, but over made-up work, so its figures are not for a comparison with those of Electron. On the
same computer, on 2027-01-01 (`40e36dfd`), with 289 changes of which 10 are open, as the middle of five starts:

| | Until the list of changes is shown | Memory |
| --- | --- | --- |
| First start | 0.59 s | 152 MB |
| Later start | 0.32 s | 100 MB |
| Later start, with [the opening animation](opening-flight.decision.md) | 0.64 s | 100 MB |

The first version in Blood (`2b9f78dc`) had 0.58 s and 147 MB, and 0.31 s and 97 MB, there on that day.

## Outside Blood

pi and opencode load TypeScript, so their plugins stay that. Android gives some things only to Java, and
[speech](speech-to-text-on-the-server.decision.md) is whisper.cpp. Small C files reach what Blood does not. Builds, scripts,
installers and tests are [TypeScript on Bun](typescript-around-corvi.decision.md).

## Leaving Blood

This is not undone in a day. What names no language stays: the files on disk, `apps/api/shapes.json`, the protocol of the
terminal host, and the tests in `tests/server` and `packages/terminal-host/test`, which a program in another language has to
pass. Until such a program is there Corvi goes on with the version of Blood that it is pinned to, which each computer has.
The last version in TypeScript has the tag `last-typescript`.
