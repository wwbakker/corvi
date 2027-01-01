# @corvi/blood

## Owns

The [Blood](https://github.com/anomalyco/blood) compiler that Corvi's Blood code is built with: its one version,
the checksums of its downloads, finding or fetching it, and running it.

- `@corvi/blood/node/blood`: `runBlood`, `lintBlood`, which also fails on advice, `bloodRefusal` for a computer that can have none, and `installSettings` and `withInstallSettings`, with which an
  [install builds apart](../../docs/principles/decisions/installs-build-apart.decision.md).
- `src/node/main.ts`: the same from a shell or CI, in the directory it is called from:
  `bun ../../../packages/blood/src/node/main.ts test`.

## Does not own

The Blood code and what else its builds need: Clang (`@corvi/terminal-host`), the Android SDK (`@corvi/android`).

## Invariants

- It imports only `node:` modules, so CI and an image can run it before `bun install`.
- An installed Blood of this version is used, and never changed. A download goes to `~/.cache/corvi/blood`, and only
  when its checksum is the pinned one.
- Corvi moves to each new version [when it can](../../docs/principles/decisions/terminal-host-in-blood.decision.md). Change it
  and the checksums (`SHA256SUMS.txt` of the release) in `src/node/blood.ts`, and the `toolchain` in each `package.blood` and
  `workspace.blood` that has one: the tests of the packages with Blood code find one that was forgotten. Then follow the
  release's `UPGRADE.md`, with `pkg update` in `apps` and in `packages/terminal-host/host`.
