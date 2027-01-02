---
summary: "Closing the window leaves Corvi in the tray, or in the menu bar of macOS, and Exit ends it. On Linux Corvi speaks D-Bus itself for that."
from:
  - id: joy-and-craft
    because: "Agents work while nobody looks: Corvi goes on telling what they need, and is one click away."
  - id: simplicity
    because: "The window is hidden and not closed, so nothing has to be handed over. A few kinds of messages over a socket need no library."
context: >
  Blood 0.0.30 has no tray, no menu bar and no D-Bus that a program can use, but it can hide a window. No program that comes with a desktop
  shows an icon with a menu for another one, as `notify-send` shows a notification. libdbus would be one more thing to install before an
  update can be built.
reviewed: 2027-01-02
---

| Decision | Reason and boundary |
| --- | --- |
| A window that is closed is hidden, only while a bar really shows the icon | Without one there would be a Corvi that nobody can see or end. A window whose icon is gone for good comes back by itself. |
| Starting Corvi again brings the open window to the user, from the tray or from behind others | Whoever starts it wants the window they had. Another window is asked for: **New window** in the desktop's launcher, or `--another`. Where the desktop lets nothing bring a window forward, a start opens another one beside a window on screen, since it would otherwise seem to do nothing. |
| It begins again as the version that was installed meanwhile, but not while something in it would be lost | Unsaved edits, an open dialog, and an idea or backlog entry that was begun are worth more than the new version, which **Restart now** gives too. |
| A window that begins again opens on the page it was on | Nobody chose to leave that page. The page is in the window's own file only for that moment: an ordinary start is at the project that was used last. An argument would stop an older version from starting, which refuses one that it does not know. |
| One icon for the windows that share a server | It belongs to the window that started the server, since only that one can restart it. |
| Exit asks when terminals are active, with both answers, and so does Cmd+Q | Leaving them running is the first answer. Only here can the [terminal host](terminal-host.decision.md) be ended with Corvi. |
| A row that cannot work is not there | A Wayland window cannot bring itself forward. Where no helper of the desktop does it, Open is there only for a window that is away. |
| The icon has a dot while a question or an agent waits, in any workspace | Without a window there is nothing else that keeps saying it: a notification goes away. What is picked in the column is about the pages, and not about Corvi as a whole. |
| On macOS the icon is a status item of AppKit | It needs a file in Objective-C, `menubar.m`. What is pressed comes through a pipe, so that the window's loop waits for it as for a connection. |
