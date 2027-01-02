# @corvi/desktop

## Owns

Installing Corvi on a computer: `src/install.ts`, with a half for macOS (`src/mac.ts`: an app bundle), one for Linux
(`src/linux.ts`: a folder, a launcher and a desktop entry) and one for Windows (`src/windows.ts`: a folder and a
`corvi.cmd` launcher). It builds all programs from this checkout first, and replaces nothing when that fails.

## Does not own

The programs, and which of them there are: `apps/window/src/parts.ts`.

## Invariants

- An installed Corvi updates itself with this installer out of the new version, also one of before the window was in Blood.
  The folder, its commands and their arguments stay as they are, and so does the place of what the app starts from.
- `install --in-place <bundle>` replaces the bundle of an app that runs, and leaves that running: it is the one that asks.
- `src/old-app.ts` waits on macOS until an Electron app of before has ended, and opens the new one then. It goes by the
  app's own process, never by a name.
- It runs before `node_modules` is there or up to date: what it uses of other packages is imported after `bun install`.

## Verification

Never try it on the Corvi that is used. Give it a `HOME`, `XDG_DATA_HOME` and `XDG_STATE_HOME` of its own.
