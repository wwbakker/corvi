---
summary: "The terminal host is written in Blood, one small program that each computer builds from source."
from:
  - id: joy-and-craft
    because: "The host runs all day beside everything else, so what it costs and how fast it answers are felt all day."
  - id: innovation
    because: "It is a small process behind a protocol that is ours, so it is a good place to see how far Blood carries."
  - id: simplicity
    because: "One language runtime fewer beside the server, no native module to pin, and a host that runs the same under every test and app."
context: >
  Node cost 86 MB for a host that did nothing, and its ptys needed a native module that Bun could not drive.
  Blood is young and changes often. Corvi's few users build it from source already. It was the first of
  Corvi's programs in Blood; [the others](corvi-in-blood.decision.md) followed.
reviewed: 2026-12-30
---

| Decision | Reason and boundary |
| --- | --- |
| The whole host is Blood (`packages/terminal-host/host`), and there is no Node host beside it | Two would have to be kept the same. The protocol, its version and the records beside the socket did not change, so an older host is adopted as before. |
| One thread owns all state and sleeps in the poller; a thread per session waits for its program's end, and one runs `ps` | The state needs no locks. Blood cannot watch `SIGCHLD`, so the wait is a small C function (`wait_exit.c`) that leaves the child to be reaped: a pid is never signalled after it is somebody else's. |
| Nothing a program or a client says may be an index or a sum before it is checked | In Blood an index out of range or an overflow ends the process, and with it every shell. The seeded tests feed it malformed input; run them longer with `blood test -k strange --fuzz 60s`. |
| Built from source by `bun run build:host`, into a directory named by the build id | Corvi has no releases to carry a binary. Clang is the user's to install. A second build does nothing. |
| One package gets the compiler for all of Corvi: `packages/blood` | It has the one pinned version with its checksums, uses an installed Blood of that version or downloads it into Corvi's own cache. It is the only package the host's build depends on. |
| Corvi moves to a new release of Blood whenever it can, together with other updates or by itself | A release may change the language, and the steps between two that follow each other are small and come with a guide. Skipped ones add up, and leave Corvi with workarounds that are not needed any more. "Can" is that all checks and tests pass on it, with the code adapted. When they do not, the old release stays and the change that tried says why. Everything moves together. |

## What it brought

On one Linux x64 computer, against the same host on Node 26:

| | Node | Blood |
| --- | --- | --- |
| Start, until it can be reached | 59 ms | 2 ms |
| Memory, idle | 86 MB | 3 MB |
| Memory, with 20 full replay buffers | 200 MB | 88 MB |
| 100 MB of output to one client | 389 ms | 240 ms |

## Leaving Blood

The protocol (`src/protocol.ts`) and the process tests (`test/host.test.ts`) name no language: a host in another
one has to pass them. The rules' own tests (`host/src/*_tests.blood`) say the rest.
