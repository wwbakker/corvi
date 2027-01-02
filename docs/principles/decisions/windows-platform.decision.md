---
summary: "Corvi runs on Windows through the same native programs, with platform paths, process handling and the terminal host's port in one place."
from:
  - id: simplicity
    because: "One codebase and one set of packages, with small platform branches, keeps Windows beside macOS and Linux."
  - id: local-reasoning
    because: "Where folders live, how a shell is started and how a process is watched are named functions in corvi_places and the desktop names module, not scattered guesses."
context: >
  Blood 0.0.30 ships a native Windows compiler, UI host, pseudo-terminal (ConPTY) and desktop integration. Corvi's desktop
  installer, files, processes and terminal host still assumed POSIX paths, `/bin/sh` and unix sockets.
reviewed: 2027-01-02
---

| Choice | Reason and boundary |
| --- | --- |
| Native Windows paths in `APP`/`LOCALAPPDATA`, with XDG still winning when set | Windows users find configuration, state and caches where the system expects, while tests and shells can isolate every location. |
| A folder and a `corvi.cmd` launcher, not an installer service | Installation stays a copy of the programs from the checkout, like Linux, and works without administrator rights. |
| The terminal host listens on loopback with its port in a sidecar file on Windows | Blood 0.0.30's `std.sys.Unix` is not implemented on Windows yet; the wire protocol is unchanged and POSIX keeps its unix socket. |
| Desktop integration uses Blood's Windows backend | `ui.desktop` already provides links, notifications and the clipboard without helper programs. |
| TLS is libcurl on Windows too, in a version that Corvi pins and builds, with the TLS and certificates of Windows (SChannel) | One way to connect and to check a certificate has one set of mistakes to find. macOS and Linux keep the libcurl of the system, which is updated with it; Windows has none to build with, so there a new version of curl is Corvi's to take (`apps/server/src/libcurl.ts`). |
| `corvi launch` starts an agent, not a shell | `cmd` and PowerShell do not read the lines of `sh`, and the `sh` of Git makes a path of Windows of a message such as `/compact`. Scripts of users do run in Git's `sh`. |
| `cmd` runs a batch file, with its words quoted by Corvi | npm installs agents as `.cmd`, which Windows does not start itself. Such a file takes no text of more than one line, so there a first message loses its line ends. |
| A file asks the server to end | Windows has no signal for it: what is sent there ends a process in the middle of its work. |
| A lock keeps a second terminal host away | Any port is free, so the address does not, as the unix socket does elsewhere. |
| An install moves what runs aside | A program that runs can be renamed on Windows, but not replaced or deleted. |
| CI tests only what is specific to Windows, and only for a change to that | As [on macOS](macos-once-a-night.decision.md): the rules of Corvi are the same everywhere, and nothing should wait for testing them twice. |
