---
summary: "The phone holds its own quiet connection to the server for notifications, instead of using a push service."
from:
  - id: simplicity
    because: "It uses the listener and the device token the phone already has: no account, no second service to run, and nothing about the user's work leaves their machines."
  - id: joy-and-craft
    because: "The phone speaks up only when nobody is at the computer, so one event does not ring twice."
context: >
  The server can be reached over Tailscale only. Google's push service needs a Google project and a key in
  the app, and sees every message; ntfy needs a second app or a server. The app is not in a store, whose
  rules limit asking to run without battery optimisation.
reviewed: 2026-12-29
---

| Decision | Reason and boundary |
| --- | --- |
| A foreground service reads `GET /api/notices`, with a ping every minute | Android stops anything less soon after the app is closed. The price is a silent line among the notifications, and some battery. |
| The server decides what notifies, from Settings → Notifications | The same event gives the same notice everywhere; the phone has one switch of its own: on or off. |
| The event log tells what was not told yet, at each ping and new connection; an id that the client gives back says what was | A phone loses its connection all the time, and an event can reach the log seconds after it happened. Nothing is kept per device. |
| Notices are held back while a window is used, until two minutes after | A window in sight is not proof of a user: they may have walked off with it open. |
| A tap opens the page of the change or project, not the terminal | Opening a terminal takes it from the computer and gives it the phone's size, which a user who only looks did not ask for. |
| A tap on several notices at once opens the tree of projects and keeps them | A notice goes when the user saw what it is about, or put it away. Android's own group takes all of them away unread. |

If the app moves to a store, or battery use is a problem, look again at a push service that carries only
"something happened", with the phone reading the rest from the server.
