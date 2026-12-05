# @corvi/web

## Owns

The page's composition and its build: `src/main.tsx` renders the Corvi UI (`@corvi/ui-corvi`)
with the terminal (`@corvi/ui-terminal`) in its slot and keeps the kitty image shelf around it;
`src/styles.css` stacks xterm's sheet under the UI's; `src/page/` holds the HTML, manifest and
icons; `src/node/` builds the bundle (`build.ts`, `bun run build:web`, `bun run dev:web`) into
`apps/web/dist` and fetches the fonts (`fonts.ts`). The server serves that directory.

It also keeps the public host contract the desktop app imports (`./host`, `./chrome`), as
re-exports of the Corvi UI's.

## Does not own

The UI itself (`packages/ui-corvi`, `packages/ui-terminal`), the server, its routes, capabilities
or storage.

## Public entrypoints

- `./host`: the host capability vocabulary (`HostNotice`, `CorviHost`, `HostPlatform`)
- `./chrome`: the window chrome geometry the desktop host and the page share
- `./build`: `buildWeb`, `bundledSourceDirs`
- the built page in `apps/web/dist` (not an importable entrypoint)

## Dependencies

`@corvi/ui-corvi` and `@corvi/ui-terminal`, plus `react`, `react-dom` and `esbuild`
(the build only). No Node built-ins outside `src/node/`.

## Verification

`bun run typecheck`, `bun run lint`, `bun run boundaries`, `bun run test`. `test/` covers the build
and the fonts; the page itself is tested by its packages and by the integration tests' `tests/integration/e2e/`.
