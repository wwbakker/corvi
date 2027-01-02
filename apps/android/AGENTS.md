# @corvi/android

## Owns

The Corvi app for Android: a client of a Corvi server's external listener, reached over Tailscale.
It pairs as a device, like a browser on another machine does.

- `core`: the app's rules, in Blood: its state and how it changes
  (`model.blood`, with what has terminals in `owner.blood`, the tree of projects and changes in `tree.blood`, the new-change form in `new_change.blood`, dictation and having the computer set it up in `voice.blood` and its own update in
  `update.blood`), and the
  wire to the Java shell (`shell.blood`), with what a terminal's socket and pairing say (`wire.blood`). It depends only on
  the types of the API, so its tests run on any machine.
- `app`: the screens (`view.blood`), the text fields (`fields.blood`), the terminal on screen
  (`console.blood`, over Blood's own terminal pane), the app behind one view (`live.blood`) and the library
  Android loads (`main.blood`, `shell.c`).
- `java`: the shell around it. `Shell` owns the network, with `TerminalLink` the terminal's socket and
  `Dictation` what is spoken, `TokenStore` the pairing, `TerminalInput` the
  keyboard while a terminal is open, `NoticeService` the connection for notifications (`Notice` is one,
  `Notices` whether they are wanted and allowed), `Recorder` one dictation, and `Updater` the download and
  install of a new version of the app.
- `src/build.ts`: the build, and everything else that needs the Android SDK. The server runs it for updates
  and for the install over USB.

## Does not own

The API. Its types are in `../api/phone` (`corvi_phone_api`), which has only those that the app uses, and shares the
namespace `corvi_api` with the rest in `../api`. To use another one, move it to `../api/phone`: that package is part of the
app's version, and the rest of the API is not. The icons are the window's (`../window/icons`), and so are the colours, the sky
and the raven (`../window/theme`). How a terminal is seen that is larger than the screen is in `../glass`, which the window uses too. `test/shell.test.ts` holds what goes without these types, such as what the
Java code reads, to `apps/api/shapes.json`.

## Entrypoints

`bun apps/android/src/build.ts --install` builds the APK, puts it on the connected device and opens
it; the head of the file lists the other flags. The build gets its compiler from `@corvi/blood`. From `apps`, `blood test android/core` tests the
rules and `blood check android/app` checks the screens. Without that Blood installed, or when a newer one refuses the checkout,
write `bun ../packages/blood/src/node/main.ts` for `blood`.
Every checkout signs with one key, `$XDG_DATA_HOME/corvi/android/debug.keystore` (`~/.local/share` by
default): Android refuses an update signed with another.

A build with `--debug` may also reach a server without TLS on the emulator's own computer (`10.0.2.2`). Since Android 17 that
takes a permission, which only this build has and which it does not ask for:
`adb shell pm grant nl.wwbakker.corvi android.permission.ACCESS_LOCAL_NETWORK`.
`bun run sandbox:server --agents working,done,input --remote` starts one, and prints the address and a pairing
code. The app needs a few seconds before it takes a tap, the first time.

An emulator of your own, that keeps nothing and leaves the others alone, is started from the Android SDK with
`emulator/emulator -avd <name> -read-only -no-snapshot -no-window -no-audio -port 5584`, and addressed with `adb -s emulator-5584`: `emu kill` stops
it, `exec-out screencap -p` is a picture, and `shell settings put system font_scale 1.8` is a large text size. Judge how fast something
scrolls with `-gpu host` only, and beside the app of before: drawn in software it takes about 0.3 seconds a frame, whatever is on it.

To hear it as a blind user does, turn TalkBack on there (`settings put secure enabled_accessibility_services
com.google.android.marvin.talkback/com.google.android.marvin.talkback.TalkBackService`, and `accessibility_enabled 1`). `adb shell input` goes
past it: touch with `adb emu event mouse <x> <y> 0 <1|0>`. `adb shell uiautomator dump` prints every name, and turns TalkBack off until it is set
again.

To check notifications there:

- `adb shell dumpsys deviceidle force-idle` (after `dumpsys battery unplug`) puts the phone to sleep.
- `adb shell dumpsys notification --noredact` prints what is shown. No `tag=summary` may stay there without a notice of its
  channel: tap, swipe away and open the last one, and let a window's next notice be silent after one that sounds.
- The server holds notices back while a window is used, so look with none open.

A sandbox has its data in its own root, so what you set up there, such as voice, is not in the Corvi you use. To check an
update there, build with that folder too: `XDG_DATA_HOME=<root>/data`. Install one build, change a source file, build with
`--debug --offer <root>/data/corvi/android`, and start the sandbox with `--root <root>` after that.

The emulator hears speech through its gRPC call `injectAudio`; start it with `-grpc <port>
-grpc-use-token`, since without the token anyone on the network can control it.

## Invariants

- What can be pressed and is no `button_box`, whose text is its name, has one from `describe_label` (`describe` gives a value, which is dropped without a name), and the texts in it are
  `decorative`, so that a screen reader stops there once. It hears of the page through `blood_android_reader` alone, which `BloodView` does not miss.
- The device token never enters Blood: Java adds it to each request. It is stored encrypted, is left out
  of backups, and is sent only to the address the user typed.
- `core/model.blood` does no I/O. It answers an event with commands, and the shell carries them out.
- The numbers in `core/shell.blood` and those in `Shell`, `TerminalLink`, `Dictation` and `Updater` are one
  protocol: change both together.
- The app's version name is a hash of its sources (`src/inputs.ts`), with `../api/phone`, `../glass`, `../window/icons`, `../window/theme` and the workspace and lock file of `apps`, and the version code never changes. Another
  name than the server offers means an update, also to an older one. A source file that is left out of the hash changes the
  app without an update.
- An update is installed only when every byte is what the server promised, and only when the user asks.
- News from the server says what changed, not how. The app reads that again, and reads everything when
  the connection comes back.
- `Shell`'s network is open only while the app can be seen. That also gives a terminal the size of the
  computer's window again when the phone is put away. `NoticeService` alone goes on, with
  one connection that carries nothing but notices, and only while Android lets them be shown.
- `NoticeService` keeps the id of the last message, and only after it showed what the message holds: the
  next connection gives it back, and the server tells the rest. The server pings every minute, so silence means a lost connection.
- The tree follows the rules of the window's column (`../window/app/src/window/branches.blood`), and looks like it, with rows for a finger. `../api/tree.json` has answers of a
  server and the tree that both make of them, and a test of each reads it: change them together.
- A notice about the change or project on screen is not shown, and opening one takes its notices away. The
  model says which one that is (`VIEWING`). When the app comes back in sight, that waits for `onResume`: only then has
  Android told of a tapped notification, which leads away from what was on screen.
- Notices are in a group for each channel, with a summary of our own that is never `setAutoCancel`: Android takes all of a
  group away with its summary, as it does with the one it makes itself. For the same reason an empty group's summary goes
  only once nothing was shown for two seconds: Android lists a new notice late.
- What a notice is about crosses to Java and back as its key in the server's list of terminals: a change's id, or
  `project/<workspace>/<id>`. `Notice` makes it and `core/owner.blood` reads it.
- A recording ends when its target leaves the screen or the app is put away. Its events carry a number, as
  a terminal's do. Spoken text never runs anything: no Enter is added.
- A terminal's sockets are numbered, and each of their events carries the number, so that a late word of
  an earlier socket is dropped.
- Terminal output and typed text do not pass through the model: `live.blood` hands them to the console.
  It acknowledges output, and `TerminalLink` reads no further than a fixed amount ahead of that, so a flood
  slows the connection down instead of filling the phone's memory. The server then closes a page that
  is far behind, to start it over from the screen: `Model.is_joining` keeps that from the user, and
  the console holds what they type until the session is back.
- The terminal draws with a font the app brings (`FONT` in `src/build.ts`), bound before anything is
  measured. Android has no icons for prompts and agents, and draws some of their marks as emoji.
- A view's window does not know its host. Ask `ui.WindowHost` with the view's handle to measure text;
  `Window.measure_text` answers 0 on Android.
