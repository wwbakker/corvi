---
summary: "The Android app is written in Blood, with a small Java shell for what Android gives only to Java, and is a paired device like any other."
from:
  - id: innovation
    because: "The user wants to try Blood, and an app of a few screens beside the desktop is a place to try it without the rest of Corvi depending on it."
  - id: simplicity
    because: "The phone speaks the API the browser speaks, over the listener and device tokens that exist, so the server has no second way in."
context: >
  Blood is a young language with its own UI toolkit for Android and a terminal pane that draws natively.
  The app shows changes, terminals and questions, makes changes, takes dictation and notifies; each computer
  builds its own from source, and it has no release.
reviewed: 2026-12-27
---

| Decision | Reason and boundary |
| --- | --- |
| Screens, state and the terminal are Blood (`apps/android/core`, `apps/android/app`); network, token, keyboard and clipboard are Java (`apps/android/java`) | Blood's terminal pane is a real one, so the phone needs no web view and no xterm.js. HTTP over TLS with the system's certificates, the Keystore and the input method are Android's own, and a socket in Java works the way every Android app's does. |
| The rules live in a package without dependencies (`core`), and the shell only carries out what they ask | It is tested on any machine and in CI. The screens are type-checked there and otherwise looked at on an emulator: Blood's UI package does not link for a test on Linux. |
| The app decodes the API itself, from samples held to `packages/contracts` | Blood cannot import the TypeScript contracts. A test on each side of the same sample says when one moved. |
| Blood is pinned to one release, by `packages/blood`, which the [terminal host](terminal-host-in-blood.decision.md) and CI use too | A new release may change the language. Moving is a change of its own. The build asks for that release by name, since a newer Blood refuses an old one in a checkout it is not told to trust. |
| Built without Gradle, by `apps/android/src/build.ts` | It is a page of calls to the SDK's own tools, and Blood makes the native library either way. |

## Leaving Blood

If the language or its Android support stops being kept up, the API, the pairing and the Java shell stay.
What is written again is `core` and `app`; `core/model_tests.blood` says what they have to do.
