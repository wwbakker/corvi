---
summary: "The Android app is written in Blood, with a small Java shell for what Android gives only to Java, and is a paired device like any other."
from:
  - id: innovation
    because: "An app of a few screens beside the desktop was a place to try Blood before the rest of Corvi depended on it."
  - id: simplicity
    because: "The phone speaks the API that the window speaks, over the listener and device tokens that exist, so the server has no second way in."
context: >
  Blood is a young language with its own UI toolkit for Android and a terminal pane that draws natively.
  The app shows changes, projects, terminals and questions, makes changes, takes dictation and notifies; each computer
  builds its own from source, and it has no release.
reviewed: 2026-12-31
---

| Decision | Reason and boundary |
| --- | --- |
| Screens, state and the terminal are Blood (`apps/android/core`, `apps/android/app`); network, token, keyboard and clipboard are Java (`apps/android/java`) | Blood's terminal pane is a real one, so the phone needs no web view. HTTP over TLS with the system's certificates, the Keystore and the input method are Android's own, and a socket in Java works the way every Android app's does. |
| The rules live in a package that needs only the types of the API (`core`), and the shell only carries out what they ask | It is tested on any machine and in CI. The screens are type-checked there and otherwise looked at on an emulator: Blood's UI package does not link for a test on Linux. |
| The app reads the API in the types that the server writes it in, of a package with only what the app uses (`apps/api/phone`) | They cannot drift apart, and a change of the rest of the API offers phones no update ([contracts](boundary-contracts.decision.md)). |
| The icons are those of the window, and so are the colours, the sky and the raven of its default theme. Each is a package with nothing else in it (`apps/window/icons`, `apps/window/theme`) | The two look like one Corvi and cannot drift apart, and a change of the rest of the window offers phones no update. |
| Blood is pinned to one release, by `packages/blood`, as for all of Corvi | It moves [with all of Corvi](terminal-host-in-blood.decision.md). The build asks for that release by name, since a newer Blood refuses an old one in a checkout it is not told to trust. |
| Built without Gradle, by `apps/android/src/build.ts` | It is a page of calls to the SDK's own tools, and Blood makes the native library either way. |

## Leaving Blood

If the language or its Android support stops being kept up, the API, the pairing and the Java shell stay.
What is written again is `core` and `app`; `core/model_tests.blood` says what they have to do.
