# Running Corvi on Windows

Corvi's default installation route is `bun run app:install`, which builds the window, server and terminal host from
this checkout and installs them under your user profile. This guide lists the steps and prerequisites for Windows 10/11
x64.

## Requirements

- Windows 10 or 11 on x64, with a processor of the Haswell (Intel, 2013) or Zen (AMD, 2017) generation or newer.
- [Git for Windows](https://git-scm.com/download/win) on `PATH`. Its `sh` also runs the scripts of your workspaces.
- [Bun](https://bun.sh) 1.5 or newer on `PATH`.
- Clang 19 or newer with `lld-link`. The LLVM installer is the easiest way to get both. `bun run app:install` also
  looks for LLVM in its usual Windows install folders (`%ProgramFiles%\LLVM\bin`, `%LOCALAPPDATA%\Programs\LLVM\bin`
  and their siblings), so adding it to `PATH` is only needed if it lives somewhere else. The compiler paths are used for
  the build; `app:install` does not change your persistent `PATH`.
- Visual Studio Build Tools 2022 with the **Desktop development with C++** workload, which provides MSVC, the Windows SDK
  and the Windows headers and libraries that Blood's native programs link against. The Windows SDK alone is not enough on
  a machine without the MSVC build tools.

No libcurl development files are needed on Windows: the first build downloads the source of the libcurl that Corvi pins, and
builds it with Clang into `%USERPROFILE%\.cache\corvi\curl`. It uses the TLS and the certificates of Windows. The Blood
compiler pinned by this checkout is downloaded automatically into `%USERPROFILE%\.cache\corvi\blood\<version>` the first
time it is needed.

Check the tools in PowerShell or Command Prompt before building:

```powershell
git --version
bun --version
clang --version
where.exe clang
where.exe lld-link
```

## Build and install

From the root of your Corvi checkout:

```powershell
bun run app:install
```

The first build takes several minutes; later builds reuse the compiler cache. `app:install` runs `bun install` first,
then builds:

- `%LOCALAPPDATA%\corvi\app\corvi-window.exe` — the window;
- `%LOCALAPPDATA%\corvi\app\corvi.exe` — the server, command line, MCP server and hooks;
- `%LOCALAPPDATA%\corvi\app\corvi-terminal-host.exe` — the terminal host;
- `%LOCALAPPDATA%\corvi\app\integrations\` — the agent integrations;
- `%LOCALAPPDATA%\corvi\bin\corvi.cmd` — the `corvi` launcher.

If something fails, the previously installed files stay as they were. The `corvi` launcher runs `corvi start` to open
the window; every other command controls the Corvi server that is running. Add
`%LOCALAPPDATA%\corvi\bin` to your `PATH` to run `corvi` from any terminal:

```powershell
corvi start
corvi change list
```

You can also run the launcher by its full path without changing `PATH`:

```powershell
& "$env:LOCALAPPDATA\corvi\bin\corvi.cmd" start
```

## Files and folders

| What | Where on Windows |
| --- | --- |
| Configuration | `%APPDATA%\corvi\config.json` |
| Secrets of the configuration | `%APPDATA%\corvi\secrets.json` |
| Installed programs | `%LOCALAPPDATA%\corvi\app` |
| Launcher | `%LOCALAPPDATA%\corvi\bin\corvi.cmd` |
| State, terminal host recordings and the log | `%LOCALAPPDATA%\corvi\state` |
| Workspace data (feedback, voice) | `%LOCALAPPDATA%\corvi` |
| Server log | `%LOCALAPPDATA%\corvi\state\log` |
| Build cache | `%USERPROFILE%\.cache\corvi\install` |

`HOME`, `XDG_CONFIG_HOME`, `XDG_DATA_HOME`, `XDG_STATE_HOME`, `XDG_CACHE_HOME`, `CORVI_CONFIG` and the other
`CORVI_*` variables still override these if you set them for a sandbox or test run.

## Running from the checkout without installing

```powershell
bun run app:run
bun run app:run --server http://127.0.0.1:43117
bun run app:try
```

`app:run` places the built programs in `apps\window\out\app` and starts the window. `app:run --drawn` builds and opens
the window over made-up data without a server.

## Updating and uninstalling

Updates are edited from **Settings → Updates** in the installed app or by running `bun run app:install` again from the
updated checkout. The installed server keeps running the old binaries until **Restart now** (or closing and reopening
the app); terminals survive a restart through the terminal host.

Uninstall with:

```powershell
bun run app:uninstall
```

This removes the installed programs, launcher and build cache; your configuration, changes, settings and log are left
alone.

## Troubleshooting

- **`Corvi cannot be built without: Clang`** — install LLVM, then either let `bun run app:install` find it in the usual
  `Program Files\LLVM\bin` or `%LOCALAPPDATA%\Programs\LLVM\bin` folder, or add its `bin` folder to your user `PATH`
  and reopen the terminal so `clang --version` and `where.exe clang` work.
- **Link errors mentioning missing `.lib` files or Windows SDK headers** — install the Visual Studio Build Tools 2022
  **Desktop development with C++** workload (MSVC and the Windows SDK), then run `bun run app:install` again.
- **The window does not start** — run the built window directly to see its error:
  `%LOCALAPPDATA%\corvi\app\corvi-window.exe --list`. Check `%LOCALAPPDATA%\corvi\state\log` for the server's output.
- **`bun` is not recognized** — make sure Bun's install folder is on `PATH`; open a new terminal after installing it.
- **An agent's tools are missing** — agents launched from Corvi get the server's `corvi` command from the installed
  folder; from a plain terminal, run `corvi` from `%LOCALAPPDATA%\corvi\bin` or add that folder to `PATH`.
