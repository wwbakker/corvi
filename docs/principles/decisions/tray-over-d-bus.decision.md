---
summary: "Closing the window leaves Corvi in the tray, or in the menu bar of macOS, and Exit ends it. On Linux Corvi speaks D-Bus itself for that."
from:
  - id: joy-and-craft
    because: "Agents work while nobody looks: Corvi goes on telling what they need, and is one click away."
  - id: simplicity
    because: "The window is hidden and not closed, so nothing has to be handed over. A few kinds of messages over a socket need no library."
context: >
  Blood 0.0.28 has no tray, no menu bar and no D-Bus, but it can hide a window. No program that comes with a desktop shows an icon with a
  menu for another one, as `notify-send` shows a notification. libdbus would be one more thing to install before an update can be built.
reviewed: 2026-12-30
---

| Decision | Reason and boundary |
| --- | --- |
| A window that is closed is hidden, only while a bar really shows the icon | Without one there would be a Corvi that nobody can see or end. A window whose icon is gone for good comes back by itself. |
| Starting Corvi again brings back a window that is away | Whoever starts it wants the window they had. When another version was installed meanwhile, it begins again as that. A second window can still be opened beside one that is on screen. |
| One icon for the windows that share a server | It belongs to the window that started the server, since only that one can restart it. |
| Exit asks when terminals are active, with both answers, and so does Cmd+Q | Leaving them running is the first answer. Only here can the [terminal host](terminal-host.decision.md) be ended with Corvi. |
| A row that cannot work is not there | A Wayland window cannot bring itself forward. Where no helper of the desktop does it, Open is there only for a window that is away. |
| The icon has a dot while a question or an agent waits, in any workspace | Without a window there is nothing else that keeps saying it: a notification goes away. What is picked in the column is about the pages, and not about Corvi as a whole. |
| On macOS the icon is a status item of AppKit | It needs a file in Objective-C, `menubar.m`. What is pressed comes through a pipe, so that the window's loop waits for it as for a connection. |
