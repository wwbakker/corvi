# @corvi/android

## Owns

The Corvi app for Android: a client of a Corvi server's external listener, reached over Tailscale.
It pairs as a device, like a browser on another machine does.

- `core`: the app's rules, in Blood: the API it reads (`wire.blood`), its state and how it changes
  (`model.blood`), and the wire to the Java shell (`shell.blood`). It depends on nothing, so its tests
  run on any machine.
- `app`: the screens (`view.blood`), the app behind one view (`live.blood`) and the library Android
  loads (`main.blood`, `shell.c`).
- `java`: the shell around it. `Shell` owns the network, `TokenStore` the pairing.
- `src/build.ts`: the build.

## Does not own

The API: `packages/contracts` defines it, and the app reads the parts it names in `wire.blood`.

## Entrypoints

`bun apps/android/src/build.ts --install` builds a debug APK, puts it on the connected device and opens
it. `blood test` in `core` tests the rules; `blood check` in `app` checks the screens.

A debug build may also reach a server without TLS on the emulator's own computer (`10.0.2.2`). Start one
with `bun run sandbox:server --agents working,done,input`, turn on remote access in its settings, and
pair with `http://10.0.2.2:<port>`.

## Invariants

- The device token never enters Blood: Java adds it to each request. It is stored encrypted, is left out
  of backups, and is sent only to the address the user typed.
- `core/model.blood` does no I/O. It answers an event with commands, and the shell carries them out.
- The numbers in `core/shell.blood` and `Shell.java` are one protocol: change both together.
- News from the server says what changed, not how. The app reads that again, and reads everything when
  the connection comes back.
- The network is open only while the app can be seen.
