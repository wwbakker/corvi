# @corvi/ui-corvi

## Owns

The Corvi UI in the page: the app shell (`src/app-root`: sources, state, navigation, sidebar,
leader mode, notifications, theme and fonts), the change pages, dashboard, settings, wizard,
workflow, editors, feedback, questions, power and pairing screens, the windows' tabs and dialogs
(`src/terminals/client`), the client registry that binds the included integrations' components
(`src/integrations/client.tsx`), the page's stylesheet (`src/app-root/styles.css`), and the host
contract the desktop app implements (`src/domain/host.ts`, `src/domain/chrome.ts`).

## Does not own

The terminal pane: the change page shows a terminal through a slot (`src/terminalSlot.ts`) that the
app fills with `@corvi/ui-terminal` and this package's tests fill with a stub. The bundle, the HTML,
icons and fonts (`apps/web`); xterm's own stylesheet. The server, its routes or storage.

## Public entrypoints

- `./app`: `CorviApp` (the whole UI, given a `TerminalSlot`) and `preparePage` (theme, mono font and
  icon font before the first render)
- `./terminal-slot`: the slot's types only — `TerminalSlot`, `TerminalPaneProps`, `TerminalPaneUpload`,
  `CheatSheetProps`, `TerminalPaneHost`
- `./host`, `./chrome`: the host contract (`@corvi/web` re-exports them for the desktop app)
- `./text-size`: the text-size chords, re-exported by `@corvi/web` for the desktop app
- `./styles.css`: the page's stylesheet

## Dependencies

`@corvi/client`, `@corvi/contracts`, `@corvi/changes`, the browser entrypoints of `@corvi/terminals`,
`@corvi/scripts-and-prompts`, `@corvi/change-workflow`, `@corvi/agents` and `@corvi/markdown`; React,
CodeMirror, `@xyflow/react` and `effect`. Never `@corvi/ui-terminal` or an application.
Browser-only: `"browser": true` in `architecture.json` forbids Node built-ins and other workspaces'
Node entrypoints anywhere in `src/`.

## Invariants

- Importing a module starts nothing: the app is rendered by `apps/web/src/main.tsx`.
- What the terminal needs from the page (fonts, preferences, where an upload goes) is passed
  through the slot's props, in this package's own types.

## Verification

`bun run typecheck`, `bun run lint`, `bun run boundaries`, and `bun run test` (or `bun test` in this
directory). `test/*.test.ts` are the UI's unit tests; `test/page.test.ts` drives the UI in a browser
on its own test page (`test/page/`): `Bun.build` bundles it with a stub terminal, and an in-process
`Bun.serve` (`test/page/server.ts`) serves it with a small fake API, without the Corvi server. The page tests
against the real server are the application's (`tests/integration/e2e/`).
