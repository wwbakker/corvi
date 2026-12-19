# @corvi/ui-terminal

## Owns

The terminal pane in the page: an xterm on a session's socket and everything it does with a
person's gestures — keys (including the CSI u ones), mouse, clipboard chords, drops and pastes,
the context menu, find, links, text-size chords — plus kitty images kept across a reattach, the
overlays it draws over the screen, and the key reference (cheat sheet).

## Does not own

Windows, tabs and which session a page shows; where a dropped file is stored; the app's fonts,
theme tokens, and the text size's limits and storage. The page that mounts the pane passes those in: the socket
URL and session, `attach`, and a `TerminalPage` (`page.ts`). In the app, `apps/web/src/main.tsx`
puts `TerminalPane` and `CheatSheet` in the Corvi UI's terminal slot (`@corvi/ui-corvi/terminal-slot`),
whose prop types they must fit; this package does not know the Corvi UI. The app's terminal styles
stay in its stylesheet (`packages/ui-corvi/src/app-root/styles/editor-terminals.css`); this package ships only xterm's
own sheet (`./xterm.css`).

## Public entrypoints

- `./pane`: `TerminalPane`
- `./page`: `TerminalPage`, what the pane needs from the page
- `./cheat-sheet`: `CheatSheet`
- `./kitty-images`: `KittyImageShelf` and its context, so an app can keep uploads across panes
- `./payload`: the upload vocabulary (`TerminalUpload`, `clipboardFileName`, …)
- `./xterm.css`: xterm's stylesheet

## Dependencies

Browser-only (`"browser": true` in `architecture.json`).

## Verification

`test/pane.test.ts` drives the pane in a browser, with the real terminal host and session bridge.
