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
| TLS on Windows uses SChannel, while macOS and Linux keep libcurl | Windows does not ship libcurl development files; SChannel verifies against the system trust store or a named CA file and gives `bun run app:install` one less prerequisite. |
