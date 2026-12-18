# @corvi/ui-file-browser

## Owns

A file browser for the page: a tree over one of several roots, with an address bar (the root
switcher and the folder the tree starts from), a toolbar, a filter, a context menu, inline naming,
and the delete and "Move to…" dialogs. Its keyboard model (`keymap.ts`, `treeModel.ts`), the file
operations as Effect programs over a provider (`operations.ts`), its icons and its stylesheet.

## Does not own

Where files live or how they are reached: a host passes each root's `FileProvider`. What a row
means to the host (git status, problems, a switched-off file), its extra menu entries, "New…"
templates, its own icons, its own delete question and the paths it refuses (a name its server
keeps for itself): the host passes them as props (`decorate`, `menuItems`, `templates`, `iconFor`,
`confirmDelete`, `checkPath`). Leader mode: the browser hands
its controls and open menu over through `FileBrowserHandle`, and Corvi's `FileBrowserPane`
(`packages/ui-corvi/src/file-browser/`) registers them. Colours: the stylesheet reads the host's
tokens by name (`--text`, `--line`, `--accent`, …) and defines none.

A `Decoration` that is `readOnly` locks the entry and, for a folder, everything in it; one that is
`fixed` locks only the entry itself (not renamed, moved, copied, cut or deleted) while what is in it
changes as anywhere else — the Configuration view's place folders.

## Public entrypoints

- `./provider`: `FileProvider`, `FileRoot`, `FileEntry`, the tagged errors and `errorMessage`
- `./browser`: `FileBrowser`, its props, `FileBrowserHandle`, and the extension types
  (`Decoration`, `HostMenuItem`, `FileTemplate`, `FileChange`)
- `./memory-provider`: `memoryProvider`, files held in memory (the sandbox page, previews, tests)
- `./file-browser.css`: the stylesheet

## Dependencies

React (with `react-dom`, for the menu's portal) and Effect only; no `@corvi/*` package. Corvi's
leader finds an open menu by `data-leader-menu`; the browser does not set it, `FileBrowserPane`
does. Browser-only (`"browser": true` in
`architecture.json`).

## Invariants

- Paths are root-relative, `/`-separated, `""` for the root. The provider is the authority on
  what is allowed; the browser hides what a read-only root or a disabled row cannot do, and shows
  a provider's refusal as it comes.
- Plain keys and the clipboard chords are the tree's (Ctrl and Meta alike); everything else is a
  control the host's keyboard layer can press. The tree handles keys on its own element, never on
  `document`.
- Each folder listing and each operation is a fiber the browser interrupts when it no longer
  wants the answer (a folder closed, the root changed, the browser unmounted), and an answer that
  arrives anyway is dropped: a listing by its token, an operation once its view is gone.
- One root is one `RootView` (`FileBrowser.tsx` keys it by the root's id and provider), so a new
  root starts over by remounting; only the clip outlives it, and pastes only where it was taken.
  The view's state changes only through `browserState.ts`'s pure `reduce`.
- A menu is drawn in the browser's dialog or the body, never inside the browser, and corrects its
  position for the containing block it lands in.
- The selection acts only on rows that are drawn (`targets` in `browserState.ts`): a row hidden by
  a fold or the filter is never deleted, moved or cut. An entry inside a selected folder goes with
  the folder, never on its own. Several entries run in turn and stop at the first failure; what
  was done stays done, and the notice says how far it got.
- A host's `menuItems` and `confirmDelete` get every target at once, in row order.
- A drag carries `targets` too, and is kept in the view (`dragDrop.ts`), never read back from
  `dataTransfer`: only this view's own drags are dropped, and a drag from the desktop or another
  app gets no highlight. A drop is refused before it runs when it would put a folder inside
  itself, as the Move picker is. A row's mousedown lets a drag start: only a Shift press is
  prevented (text selection); the tree, focusable, takes the focus.
- Focus alone puts the cursor on no row: with none, the tree's top folder is what a new entry, a
  paste or a picker's choice applies to.

## Verification

`bun run typecheck`, `bun run lint`, `bun run boundaries`, and `bun run test` from the repository root
(`bun run test --affected` picks this package's tests when it changed). `test/*.test.ts` are unit tests of the model, the keymap and the operations;
`test/browser.page.test.ts` drives the browser in Chromium on its own test page (`test/page/`),
built by `Bun.build` and served from memory, against memory providers. The sandbox page
(`/sandbox/file-browser`) shows it in the app: `bun run shot file-browser`.
