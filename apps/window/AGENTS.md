# @corvi/window

## Owns

The desktop app's window, in Blood, for macOS, Linux and Windows: a client of the server like the phone, which also starts and stops
the server that it uses. A package uses only the ones that its row names, and of what is shared with the server (`../api`, `../text`, `../flow`, `../places`) or with the phone app (`../glass`) what its
manifest names:

| Package | What it is | Uses |
| --- | --- | --- |
| `app` | The window: its pages and dialogs, what it asks the server, and what it does with the desktop | all |
| `editor` | A text that is edited: its lines, cursor, undo, finding, the rows between its lines that are not of it, what is underlined, and how it is drawn | `look`, `theme` |
| `workflow` | The drawing of a workflow, and what the pointer and the keys do to it | `look`, `theme`, `icons` |
| `terminal` | A terminal that runs: its pane, icons and symbols, keys, and connection to the server | `look`, `theme`, `core` |
| `tray` | The icon and its menu: in the tray of a Linux desktop over D-Bus, in the menu bar of macOS with AppKit. It has a namespace of its own, and knows rows, not what they do | none |
| `look` | The parts every screen is made of | `theme`, `icons` |
| `theme` | The colours of each theme, what lies behind everything in it, the raven, and the line around a workspace. The phone app has them from here, so every change of it offers phones an update | none |
| `icons` | The icons, and how one is drawn. The phone app has them from here, so every change of it offers phones an update | none |
| `core` | What only the window knows and decides, without drawing or I/O: what follows from the server's answers, a Markdown file's blocks, what is wrong in a configuration file and what can be written there | none |

`editor`, `workflow` and `terminal` do not know the window. They keep their own state and answer with what they want done or
what they heard (`PadAsk`, `BenchSays`, `Said`); `app` does it, and says to the connections what a terminal wants (`Ask`).
All but `core` and `tray` share the namespace `corvi_desktop`, so a name needs no prefix, and what is not `pub` stays inside its
package. The folders of `app/src` are for people: Blood ignores them.

Inside `app` some parts work the same way without being a package: git (`app/src/files/git.blood`), files that are made,
moved and deleted (`placing.blood`), the tree (`tree.blood`), the directories of the disk (`disk.blood`), a feedback entry (`app/src/feedback/triage.blood`), moving
what others name (`app/src/configuration/moving.blood`), the form of a new idea (`app/src/changes/idea_form.blood`), and the dialogs: of a
schedule (`app/src/pages/schedule_form.blood`), a project (`app/src/pages/project_form.blood`), a new terminal (`app/src/terminal/terminal_form.blood`),
what is asked before a change ends (`app/src/changes/asking.blood`), an issue (`app/src/changes/tracking.blood`), the name of a file
(`app/src/files/file_form.blood`), that of anything else (`app/src/window/name_form.blood`), a file that is looked for
(`app/src/files/file_search.blood`), deleting (`app/src/files/delete_form.blood`), a commit (`app/src/files/commit_form.blood`), a shelf
(`app/src/files/shelve_form.blood`), skills to import (`app/src/configuration/skills_form.blood`) and a deploy (`app/src/pages/deploy_form.blood`). Each has a structure of its own with its own methods, never the
window's `Model`, and answers with `WindowAsk`s, which `Model.do_asked` carries out. `test/parts.test.ts` holds them to that.

What a dialog keeps is in `OpenDialog` (`app/src/window/over.blood`), and gone when it closes: open and close one only with
`Model.open_dialog` and `Model.close_dialog`, and fill in what it begins with after that. Give a new dialog its state there. What `Model` has by
the names in `Choice`, `Field` and `Flag` is what the window itself remembers: also the title of a new project, which stays after Cancel, the kind of a new file and the phone of an install.

Every tree goes by `tree.blood` for its keys and `lines.blood` for its rows: change them there, for all of them. The keys that
`Ctrl+Space` shows on a page are dealt out by `window/leader.blood` in the order of the parts a page gives it (`Model.parts`), and `window/found.blood` finds the controls
in each part after it is drawn. A new control in a part needs nothing; a new part of a page goes in that list. The tree in the column
has keys of its own, in `window/tree_keys.blood`. Tests hold every
control on screen to having a key, and the keys to the order on screen.

`src/` is the TypeScript around it: `build.ts` builds, checks, tests, draws pictures and opens the window to try it (`--try`), `parts.ts` puts all of Corvi's
programs in one folder for the installer, `drive.ts` uses a real window for a test by hand, `measure.ts` measures how long Corvi takes to open and its memory (by the pictures that
`settling.ts` compares), `desktop.ts` is the desktop that nobody sees for both, and `wgpu.ts` gets the library that draws on Linux.

## Does not own

The rules of what may be done, which are the server's, and putting an installed app in its place (`apps/desktop`).

## Invariants

- Nothing that takes time is done on the thread that draws.
- The window is drawn after a message of a person or of a timer in `Session.wakes`, and otherwise only when a part of the loop's turn answers
  that it has to be (`Need`, in `app/src/window/turn.blood`): a connection that says something, and a time in `Session.sleeps`, [wake the loop and draw nothing](../../docs/principles/decisions/window-watches-its-connections.decision.md).
- Without a server the window is over a made-up one (`app/src/sample`), for the pictures and the tests. It gets the window's
  requests and answers them in the server's JSON, so there is one way through the window and no page knows which it has. A
  page that reads something new gets its answer there; a test fails while a screen's question has none.
- The types of the API are in `../api` (`corvi_api`), which the server uses too; a workflow, with its rules and its files, is in `../flow`
  (`corvi_flow`), the reading and editing of YAML and JSON in `../text` (`corvi_text`), and where the folders are and which servers run in `../places` (`corvi_places`). Their tests run with the server's. `test/api.test.ts`
  holds the news that the window knows (`Topic` in `core/news.blood`) to `apps/api/shapes.json`.
- How a terminal is seen that has the size of another client, and which part when it is larger than its room, is in `../glass` (`corvi_glass`),
  which the phone app uses too. Its tests run with the window's.
- The window finds `corvi` beside itself, starts it and ends it. One that dies is started again.
- On Linux, helpers of the desktop do what Blood's toolkit does not: `notify-send`, `wl-paste`, `xdg-open`, and `hyprctl` or
  `swaymsg` to bring the window to the foreground. Windows uses Blood's desktop library for links, notifications and the
  clipboard, and listens for the terminal host on loopback because its named pipes are not in `std.sys.Unix` yet.
- What comes over D-Bus is from other programs: `tray` checks every length before it uses it, and a test changes every byte.

## Verification

`bun run test:window` runs its types and tests, and `bun run test:window "<part of a test's name>"` its types and those tests;
on Linux those of the tray need `dbus-run-session`. Look at what you changed too
([testing](../../docs/guides/testing.md#looking-at-the-interface)).
